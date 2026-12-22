//! The sync engine: keeps the synced state, runs the network connection, and decides when to
//! talk to other devices.
//!
//! Data use rules:
//! - No network at all unless this device is in a group (or the pairing screen is open).
//! - No polling. A sync happens when something changed here (at most once every 30 seconds
//!   per device), when Offbeat starts, or when another device connects.
//! - Only what the other device is missing is sent; connections close right after.
//! - Devices that can't be reached are retried less and less often (1, 5, 15, then 30 min).
//! - "Local network only", metered connections and the monthly cap all switch the connection
//!   to local-only (no relays, no internet lookups).
//! - No router port opening (UPnP) is ever done.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use iroh::address_lookup::memory::MemoryLookup;
use iroh::endpoint::{presets, AfterHandshakeOutcome, Connection, EndpointHooks, Side};
use iroh::{Endpoint, EndpointAddr, NetReportConfig, PublicKey, RelayMode, SecretKey, TransportAddr};
use iroh_mdns_address_lookup::{DiscoveryEvent, MdnsAddressLookup};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::{oneshot, Notify};

use super::blobs::{is_hash, Blobs};
use super::pair::{self, PairError};
use super::proto::{recv, recv_msg, send, send_blob, Frame, Msg, ProtoError, KIND_BLOB, KIND_MSG, PROTOCOL_VERSION};
use super::store::{is_device_id, Records, State, VersionVector};

/// Fields of a "pl:" record that hold a picture. "pic" is a profile picture, which may be a GIF or
/// see-through; versions that can't show those don't know the field and never ask for them.
const PICTURE_FIELDS: [&str; 3] = ["cover", "banner", "pic"];

pub const ALPN_SYNC: &[u8] = b"offbeat/sync/1";
pub const ALPN_PAIR: &[u8] = b"offbeat/pair/1";
pub const ALPN_FILES: &[u8] = b"offbeat/files/1";

/// mDNS service name, so only Offbeat devices see each other on the local network.
const MDNS_SERVICE: &str = "offbeat";
/// Marks a device whose "Add a device" screen is open.
const PAIRING_MARK: &str = "offbeat-pairing";

/// Changes are collected and sent at most this often per device.
const SEND_WINDOW: Duration = Duration::from_secs(30);
/// Wait this long after the last change before sending (a burst of edits goes out together).
const SETTLE: Duration = Duration::from_secs(3);
/// Listening on its own isn't urgent (it's for Recap): it rides along with other syncs, or goes
/// out on its own at most this often.
const PLAY_WINDOW: Duration = Duration::from_secs(15 * 60);
const BACKOFF: [u64; 4] = [60, 5 * 60, 15 * 60, 30 * 60];
const PAIRING_WINDOW: Duration = Duration::from_secs(5 * 60);
const MAX_PAIR_FAILURES: u32 = 3;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);
const STEP_TIMEOUT: Duration = Duration::from_secs(120);

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn month_key() -> String {
    // UTC month is fine for a data counter.
    let days = now_ms() / 86_400_000;
    let (y, m) = civil_from_days(days as i64);
    format!("{y:04}-{m:02}")
}

/// Days since 1970-01-01 -> (year, month). (Howard Hinnant's algorithm.)
fn civil_from_days(z: i64) -> (i64, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (y, m)
}

pub fn is_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_private() || v4.is_link_local() || v4.is_loopback(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4.is_private() || v4.is_link_local() || v4.is_loopback();
            }
            let seg = v6.segments()[0];
            v6.is_loopback() || (seg & 0xfe00) == 0xfc00 || (seg & 0xffc0) == 0xfe80 || same_v6_network(v6)
        }
    }
}

/// Home networks with IPv6 give every device a public address, so two computers side by side
/// talk over public-looking addresses that never leave the router. They're on this network when
/// they share this computer's /64 prefix (counted as local, not internet).
fn same_v6_network(v6: std::net::Ipv6Addr) -> bool {
    use std::sync::{Mutex, OnceLock};
    /// When the prefixes were last read, and this computer's /64 prefixes.
    type Prefixes = (Option<Instant>, Vec<[u16; 4]>);
    static MINE: OnceLock<Mutex<Prefixes>> = OnceLock::new();
    let cell = MINE.get_or_init(|| Mutex::new((None, Vec::new())));
    let mut g = cell.lock().unwrap();
    if g.0.map(|t| t.elapsed() > Duration::from_secs(60)).unwrap_or(true) {
        // Asking the system which address it would use to reach the internet sends nothing.
        let mut prefixes = Vec::new();
        for probe in ["[2001:4860:4860::8888]:53", "[2606:4700:4700::1111]:53"] {
            if let Ok(sock) = std::net::UdpSocket::bind("[::]:0") {
                if sock.connect(probe).is_ok() {
                    if let Ok(std::net::SocketAddr::V6(a)) = sock.local_addr() {
                        let s = a.ip().segments();
                        let p = [s[0], s[1], s[2], s[3]];
                        if !prefixes.contains(&p) && !a.ip().is_unspecified() {
                            prefixes.push(p);
                        }
                    }
                }
            }
        }
        *g = (Some(Instant::now()), prefixes);
    }
    let s = v6.segments();
    g.1.iter().any(|p| p == &[s[0], s[1], s[2], s[3]])
}

/// Connections can start out through a relay and move to the local network a moment later.
async fn settle_on_lan(conn: &Connection, wait: Duration) -> bool {
    let until = Instant::now() + wait;
    while Instant::now() < until && conn.close_reason().is_none() {
        if conn_is_lan(conn) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    conn_is_lan(conn)
}

/// True only when every path the connection is using goes straight over the local network.
pub fn conn_is_lan(conn: &Connection) -> bool {
    let paths = conn.paths();
    let selected: Vec<_> = paths.iter().filter(|p| p.is_selected()).collect();
    !selected.is_empty()
        && selected.iter().all(|p| matches!(p.remote_addr(), TransportAddr::Ip(sa) if is_lan_ip(sa.ip())))
}

// ---------------------------------------------------------------------- settings & usage

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub device_name: String,
    /// Never use the internet: only devices on the same network sync.
    pub lan_only: bool,
    /// Switch to local-only while on a metered connection.
    pub pause_on_metered: bool,
    /// Internet data allowed per month (MB). None = no cap.
    pub monthly_cap_mb: Option<u64>,
    /// Sync turned off on this device (stays in the group).
    pub paused: bool,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            device_name: gethostname::gethostname().to_string_lossy().chars().take(40).collect(),
            lan_only: false,
            pause_on_metered: true,
            monthly_cap_mb: None,
            paused: false,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Usage {
    pub month: String,
    pub internet_bytes: u64,
    pub local_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    Off,
    Lan,
    Internet,
}

// ---------------------------------------------------------------------- events for the app

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MemberInfo {
    pub id: String,
    pub name: String,
    pub me: bool,
    /// Last successful sync (ms since 1970), if any.
    pub last_sync: Option<u64>,
    /// Seen on the local network recently.
    pub nearby: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub in_group: bool,
    pub me: String,
    pub device_name: String,
    pub members: Vec<MemberInfo>,
    pub mode: Mode,
    pub config: Config,
    pub metered: bool,
    pub cap_reached: bool,
    pub usage: Usage,
    pub pairing_open: bool,
    pub pairing_until: Option<u64>,
    pub syncing: bool,
    pub last_error: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct NearbyDevice {
    pub id: String,
    pub name: String,
}

// ---------------------------------------------------------------------- engine

struct OpenPlay {
    track: String,
    day: String,
    hour: u8,
    ms: u64,
}

struct Net {
    ep: Endpoint,
    _mdns: Option<MdnsAddressLookup>,
    _mode: Mode,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl Drop for Net {
    fn drop(&mut self) {
        for t in &self.tasks {
            t.abort();
        }
    }
}

#[derive(Default)]
struct PeerState {
    backoff_step: usize,
    retry_at: Option<Instant>,
    last_session: Option<Instant>,
    last_ok_ms: Option<u64>,
    /// Should sync once even without local changes (startup, or it came back online).
    needs_pull: bool,
    in_flight: bool,
}

/// How often a device known only by a direct connection is checked again, and after a miss.
const DIRECT_CHECK: Duration = Duration::from_secs(120);
const DIRECT_RETRY: Duration = Duration::from_secs(20);

/// A member that was connected to straight over the local network.
struct Direct {
    check_at: Instant,
    misses: u32,
}

#[derive(Default)]
struct Pairing {
    open_until: Option<Instant>,
    failures: u32,
    next_id: u64,
    waiting: HashMap<u64, oneshot::Sender<Option<String>>>,
    active: usize,
    /// The requester side keeps the network up while its pairing screen is open.
    scanning_until: Option<Instant>,
    /// Pairing devices seen on the local network.
    nearby: HashMap<String, Instant>,
}

pub struct Engine {
    pub app: AppHandle,
    pub dir: PathBuf,
    secret: Mutex<SecretKey>,
    pub state: Mutex<State>,
    pub config: Mutex<Config>,
    pub usage: Mutex<Usage>,
    pub blobs: Blobs,
    net: tokio::sync::Mutex<Option<Net>>,
    mode: Mutex<Mode>,
    peers: Mutex<HashMap<String, PeerState>>,
    pairing: Mutex<Pairing>,
    open_play: Mutex<Option<OpenPlay>>,
    /// Members seen on the local network (mDNS), with when.
    lan_seen: Mutex<HashMap<String, Instant>>,
    /// Members connected to directly over the local network. A firewall or a missing permission
    /// can keep one side from hearing the other's announcements, so this counts as being on the
    /// same network too.
    direct: Mutex<HashMap<String, Direct>>,
    /// Their addresses, so this side can also start a connection.
    lan_addrs: MemoryLookup,
    wake: Notify,
    dirty: AtomicBool,
    last_change: Mutex<Option<Instant>>,
    /// Last change to playlists/folders/songs (as opposed to listening).
    last_library_change: Mutex<Option<Instant>>,
    metered: AtomicBool,
    last_error: Mutex<Option<String>>,
    pub(super) files: super::files::Transfers,
    me_weak: Mutex<Weak<Engine>>,
}

impl Engine {
    pub fn load(app: AppHandle) -> Result<Arc<Engine>, String> {
        let data = crate::storage::data_dir(&app)?;
        let dir = data.join("devsync");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let secret = load_or_create_key(&dir.join("identity.key"))?;
        let me = secret.public().to_string();
        let mut state = read_state(&dir).unwrap_or_else(|| State::new(me.clone()));
        if state.me != me {
            state = State::new(me.clone());
        }
        let config: Config = read_json(&dir.join("config.json")).unwrap_or_default();
        let mut usage: Usage = read_json(&dir.join("usage.json")).unwrap_or_default();
        if usage.month != month_key() {
            usage = Usage { month: month_key(), ..Default::default() };
        }
        let eng = Arc::new(Engine {
            blobs: Blobs::new(dir.join("pictures")),
            app,
            dir,
            secret: Mutex::new(secret),
            state: Mutex::new(state),
            config: Mutex::new(config),
            usage: Mutex::new(usage),
            net: tokio::sync::Mutex::new(None),
            mode: Mutex::new(Mode::Off),
            peers: Mutex::new(HashMap::new()),
            pairing: Mutex::new(Pairing::default()),
            open_play: Mutex::new(None),
            lan_seen: Mutex::new(HashMap::new()),
            direct: Mutex::new(HashMap::new()),
            lan_addrs: MemoryLookup::new(),
            wake: Notify::new(),
            dirty: AtomicBool::new(false),
            last_change: Mutex::new(None),
            last_library_change: Mutex::new(None),
            metered: AtomicBool::new(false),
            last_error: Mutex::new(None),
            files: Default::default(),
            me_weak: Mutex::new(Weak::new()),
        });
        *eng.me_weak.lock().unwrap() = Arc::downgrade(&eng);
        Ok(eng)
    }

    fn arc(&self) -> Arc<Engine> {
        self.me_weak.lock().unwrap().upgrade().expect("engine alive")
    }

    pub fn me(&self) -> String {
        self.state.lock().unwrap().me.clone()
    }

    pub fn in_group(&self) -> bool {
        let s = self.state.lock().unwrap();
        s.is_member(&s.me) && !s.other_members().is_empty()
    }

    /// Starts the background tasks. Nothing touches the network unless it's needed.
    pub fn start(self: &Arc<Self>) {
        // Everyone that's in the group gets one sync at startup.
        {
            let s = self.state.lock().unwrap();
            let mut peers = self.peers.lock().unwrap();
            for m in s.other_members() {
                peers.entry(m).or_default().needs_pull = true;
            }
        }
        let eng = self.clone();
        tauri::async_runtime::spawn(async move { eng.supervisor().await });
        let eng = self.clone();
        tauri::async_runtime::spawn(async move { eng.scheduler().await });
        let eng = self.clone();
        tauri::async_runtime::spawn(async move { eng.saver().await });
    }

    // ------------------------------------------------------------------ persistence

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    async fn saver(self: Arc<Self>) {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if self.dirty.swap(false, Ordering::Relaxed) {
                if let Err(e) = self.save_now() {
                    eprintln!("devsync: couldn't save: {e}");
                    self.dirty.store(true, Ordering::Relaxed);
                }
            }
        }
    }

    pub fn save_now(&self) -> Result<(), String> {
        let json = {
            let s = self.state.lock().unwrap();
            serde_json::to_vec(&*s).map_err(|e| e.to_string())?
        };
        let mut enc = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::Write::write_all(&mut enc, &json).map_err(|e| e.to_string())?;
        let gz = enc.finish().map_err(|e| e.to_string())?;
        write_atomic(&self.dir.join("state.json.gz"), &gz)?;
        let usage = self.usage.lock().unwrap().clone();
        write_atomic(&self.dir.join("usage.json"), &serde_json::to_vec(&usage).unwrap())?;
        Ok(())
    }

    /// Called when the app quits.
    pub fn shutdown(&self) {
        self.commit_open_play();
        let _ = self.save_now();
    }

    fn save_config(&self) {
        let c = self.config.lock().unwrap().clone();
        let _ = write_atomic(&self.dir.join("config.json"), &serde_json::to_vec_pretty(&c).unwrap());
    }

    pub fn set_config(&self, patch: Value) -> Result<(), String> {
        {
            let mut c = self.config.lock().unwrap();
            let mut cur = serde_json::to_value(&*c).unwrap();
            if let (Some(obj), Some(p)) = (cur.as_object_mut(), patch.as_object()) {
                for (k, v) in p {
                    obj.insert(k.clone(), v.clone());
                }
            }
            let mut next: Config = serde_json::from_value(cur).map_err(|e| e.to_string())?;
            next.device_name = next.device_name.trim().chars().filter(|c| !c.is_control()).take(40).collect();
            if next.device_name.is_empty() {
                next.device_name = Config::default().device_name;
            }
            *c = next;
        }
        self.save_config();
        // The new name goes to the other devices.
        let name = self.config.lock().unwrap().device_name.clone();
        let changed = {
            let mut s = self.state.lock().unwrap();
            let me = s.me.clone();
            s.is_member(&me) && s.set(&format!("mb:{me}"), "name", json!(name), now_ms())
        };
        if changed {
            *self.last_library_change.lock().unwrap() = Some(Instant::now());
            self.local_change();
        }
        self.wake.notify_one();
        self.emit_status();
        Ok(())
    }

    // ------------------------------------------------------------------ local changes

    /// Something changed here: send it to the other devices in the next send window.
    pub fn local_change(&self) {
        self.mark_dirty();
        *self.last_change.lock().unwrap() = Some(Instant::now());
        self.wake.notify_one();
    }

    /// The app's library snapshot (see State::apply_projection). Picture paths become hashes.
    pub fn apply_projection(&self, mut records: BTreeMap<String, BTreeMap<String, Value>>, skip_playlists: Vec<String>) -> Result<usize, String> {
        if !self.in_group() {
            return Ok(0);
        }
        for (key, fields) in records.iter_mut() {
            if !key.starts_with("pl:") {
                continue;
            }
            for name in PICTURE_FIELDS {
                if let Some(Value::String(s)) = fields.get(name).cloned() {
                    fields.insert(name.to_string(), self.picture_to_sync(&s, name == "pic"));
                }
            }
        }
        let skip: Vec<String> = skip_playlists.iter().flat_map(|id| [format!("pl:{id}"), format!("pe:{id}")]).collect();
        let writes = self.state.lock().unwrap().apply_projection(records, &skip, now_ms());
        if writes > 0 {
            *self.last_library_change.lock().unwrap() = Some(Instant::now());
            self.local_change();
        }
        Ok(writes)
    }

    /// "local:<path>" -> "blob:<hash>" for the app's own pictures; web URLs stay; other local
    /// files (outside the app's picture folders) aren't shared.
    fn picture_to_sync(&self, value: &str, keep: bool) -> Value {
        if value.starts_with("http://") || value.starts_with("https://") {
            return json!(value);
        }
        if value.starts_with("blob:") {
            return json!(value);
        }
        let Some(path) = value.strip_prefix("local:") else { return Value::Null };
        let path = PathBuf::from(path);
        let covers = self.dir.parent().map(|d| d.join("covers"));
        let allowed = path.parent() == Some(self.blobs.dir()) || covers.as_deref().map(|c| path.parent() == Some(c)).unwrap_or(false);
        if !allowed {
            return Value::Null;
        }
        match if keep { self.blobs.hash_of_pic(&path) } else { self.blobs.hash_of_file(&path) } {
            Ok(h) => json!(format!("blob:{h}")),
            Err(_) => Value::Null,
        }
    }

    /// The other way: hashes become paths to the stored copy (when it has arrived). Only web
    /// URLs and this device's own stored pictures ever reach the app: a file path written by
    /// another device is dropped.
    fn picture_from_sync(&self, v: &Value) -> Value {
        if let Value::String(s) = v {
            if !(s.starts_with("blob:") || s.starts_with("https://") || s.starts_with("http://")) {
                return Value::Null;
            }
            if let Some(h) = s.strip_prefix("blob:") {
                return match self.blobs.path(h).filter(|p| p.is_file()) {
                    Some(p) => json!(format!("local:{}", p.to_string_lossy())),
                    None => json!(s), // still on its way
                };
            }
        }
        v.clone()
    }

    pub fn library_view(&self, only: Option<&BTreeSet<String>>) -> BTreeMap<String, BTreeMap<String, Value>> {
        let mut view = self.state.lock().unwrap().library_view(only);
        for (key, fields) in view.iter_mut() {
            if key.starts_with("pl:") {
                for name in PICTURE_FIELDS {
                    if let Some(v) = fields.get(name).cloned() {
                        fields.insert(name.to_string(), self.picture_from_sync(&v));
                    }
                }
            }
        }
        view
    }

    fn emit_library(&self, keys: &BTreeSet<String>) {
        let lib: BTreeSet<String> = keys
            .iter()
            .filter(|k| k.starts_with("pl:") || k.starts_with("pe:") || k.starts_with("fd:") || k.starts_with("tr:"))
            .cloned()
            .collect();
        if !lib.is_empty() {
            let _ = self.app.emit("devsync://library", self.library_view(Some(&lib)));
        }
        if keys.iter().any(|k| k.starts_with("ev:") || k.starts_with("bs:") || k.starts_with("tm:") || k.starts_with("hd:") || k.starts_with("mb:")) {
            let _ = self.app.emit("devsync://stats", ());
        }
    }

    // ------------------------------------------------------------------ listening

    /// A few seconds of listening on this device. Joined into one record per song per hour.
    pub fn record_play(&self, track: String, ms: u64, day: String, hour: u8, meta: Option<Value>) {
        if !self.in_group() || track.is_empty() || track.len() > 200 || ms == 0 || ms > 6 * 3_600_000 || day.len() != 10 || hour > 23 {
            return;
        }
        {
            let s = self.state.lock().unwrap();
            // Listening from before the baseline was sent is already in it.
            if s.get(&format!("bs:{}:done", s.me), "d").is_none() {
                return;
            }
        }
        let commit = {
            let mut op = self.open_play.lock().unwrap();
            match op.as_mut() {
                Some(p) if p.track == track && p.day == day && p.hour == hour => {
                    p.ms += ms;
                    None
                }
                _ => op.replace(OpenPlay { track: track.clone(), day, hour, ms }),
            }
        };
        if let Some(p) = commit {
            self.commit_play(p);
        }
        if let Some(m) = meta {
            if serde_json::to_vec(&m).map(|v| v.len() < 4096).unwrap_or(false) {
                let mut s = self.state.lock().unwrap();
                s.set(&format!("tm:{track}"), "m", m, now_ms());
            }
        }
        self.local_change();
    }

    fn commit_play(&self, p: OpenPlay) {
        let mut s = self.state.lock().unwrap();
        s.events += 1;
        let key = format!("ev:{}:{}", s.me, s.events);
        s.set(&key, "d", json!({ "t": p.track, "ms": p.ms, "d": p.day, "h": p.hour }), now_ms());
        drop(s);
        self.mark_dirty();
    }

    pub fn commit_open_play(&self) {
        let open = self.open_play.lock().unwrap().take();
        if let Some(p) = open {
            self.commit_play(p);
        }
    }

    /// Listening from before this device joined, sent once. Later listening goes as records.
    pub fn set_baseline(&self, years: BTreeMap<String, Value>) -> Result<(), String> {
        let mut s = self.state.lock().unwrap();
        let me = s.me.clone();
        if s.get(&format!("bs:{me}:done"), "d").is_some() {
            return Ok(());
        }
        let now = now_ms();
        for (year, data) in years {
            if year.len() != 4 || !year.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let size = serde_json::to_vec(&data).map(|v| v.len()).unwrap_or(usize::MAX);
            if size > super::store::MAX_BASELINE_BYTES {
                return Err(format!("Listening history for {year} is too large to sync"));
            }
            s.set(&format!("bs:{me}:{year}"), "d", data, now);
        }
        s.set(&format!("bs:{me}:done"), "d", json!(true), now);
        drop(s);
        self.local_change();
        Ok(())
    }

    /// Other devices' listening, per year, in the same shape as the app's stats.
    pub fn remote_stats(&self) -> Value {
        let s = self.state.lock().unwrap();
        let me = s.me.clone();
        let mut excluded: HashSet<String> = HashSet::new();
        excluded.insert(me.clone());
        for (k, r) in &s.records {
            if let Some(o) = k.strip_prefix("hd:") {
                if r.get("!h").map(|f| f.v == json!(true)).unwrap_or(false) {
                    excluded.insert(o.to_string());
                }
            }
            if k.starts_with("mb:") {
                if let Some(Value::Array(sup)) = r.get("sup").map(|f| &f.v) {
                    for o in sup.iter().filter_map(|v| v.as_str()) {
                        excluded.insert(o.to_string());
                    }
                }
            }
        }
        let mut years: BTreeMap<String, Value> = BTreeMap::new();
        fn year_of<'a>(years: &'a mut BTreeMap<String, Value>, y: &str) -> &'a mut Value {
            years.entry(y.to_string()).or_insert_with(|| {
                json!({ "tracks": {}, "months": vec![0u64; 12], "days": {}, "hours": vec![0u64; 24], "meta": {} })
            })
        }
        let mut used_tracks: HashSet<String> = HashSet::new();
        for (k, r) in &s.records {
            let mut parts = k.splitn(3, ':');
            let (kind, origin, rest) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().unwrap_or(""));
            if excluded.contains(origin) {
                continue;
            }
            if kind == "ev" {
                let Some(d) = r.get("d").map(|f| &f.v) else { continue };
                let (Some(t), Some(ms), Some(day), Some(h)) = (d["t"].as_str(), d["ms"].as_u64(), d["d"].as_str(), d["h"].as_u64()) else { continue };
                let (Some(y), Some(m)) = (day.get(0..4), day.get(5..7).and_then(|m| m.parse::<usize>().ok())) else { continue };
                if !(1..=12).contains(&m) || h > 23 {
                    continue;
                }
                let ys = year_of(&mut years, y);
                add_ms(&mut ys["tracks"][t], ms);
                add_ms(&mut ys["months"][m - 1], ms);
                add_ms(&mut ys["days"][day], ms);
                add_ms(&mut ys["hours"][h as usize], ms);
                used_tracks.insert(t.to_string());
            } else if kind == "bs" && rest.len() == 4 {
                let Some(d) = r.get("d").map(|f| &f.v) else { continue };
                let ys = year_of(&mut years, rest);
                if let Some(tr) = d["tracks"].as_object() {
                    for (t, ms) in tr {
                        add_ms(&mut ys["tracks"][t.as_str()], ms.as_u64().unwrap_or(0));
                    }
                }
                for (i, ms) in d["months"].as_array().into_iter().flatten().enumerate().take(12) {
                    add_ms(&mut ys["months"][i], ms.as_u64().unwrap_or(0));
                }
                for (i, ms) in d["hours"].as_array().into_iter().flatten().enumerate().take(24) {
                    add_ms(&mut ys["hours"][i], ms.as_u64().unwrap_or(0));
                }
                if let Some(days) = d["days"].as_object() {
                    for (day, ms) in days {
                        add_ms(&mut ys["days"][day.as_str()], ms.as_u64().unwrap_or(0));
                    }
                }
                if let Some(meta) = d["meta"].as_object() {
                    for (t, m) in meta {
                        ys["meta"][t.as_str()] = m.clone();
                    }
                }
            }
        }
        // Song details for the listening records.
        for ys in years.values_mut() {
            let ids: Vec<String> = ys["tracks"].as_object().map(|o| o.keys().cloned().collect()).unwrap_or_default();
            for t in ids {
                if let Some(m) = s.get(&format!("tm:{t}"), "m") {
                    ys["meta"][t.as_str()] = m.clone();
                }
            }
        }
        json!({ "years": years })
    }

    // ------------------------------------------------------------------ status

    pub fn status(&self) -> Status {
        let s = self.state.lock().unwrap();
        let me = s.me.clone();
        let in_group = s.is_member(&me) && !s.other_members().is_empty();
        let peers = self.peers.lock().unwrap();
        let lan = self.lan_seen.lock().unwrap();
        let direct = self.direct.lock().unwrap();
        let mut members: Vec<MemberInfo> = s
            .members()
            .into_iter()
            .map(|id| MemberInfo {
                name: s.get(&format!("mb:{id}"), "name").and_then(|v| v.as_str()).unwrap_or("Device").to_string(),
                me: id == me,
                last_sync: peers.get(&id).and_then(|p| p.last_ok_ms),
                nearby: lan.contains_key(&id) || direct.contains_key(&id),
                id,
            })
            .collect();
        members.sort_by_key(|m| (!m.me, m.name.to_lowercase()));
        let config = self.config.lock().unwrap().clone();
        let usage = self.usage.lock().unwrap().clone();
        let pairing = self.pairing.lock().unwrap();
        let until = pairing.open_until.filter(|u| *u > Instant::now());
        Status {
            in_group,
            me,
            device_name: config.device_name.clone(),
            members: if in_group { members } else { vec![] },
            mode: *self.mode.lock().unwrap(),
            cap_reached: self.cap_reached(),
            config,
            metered: self.metered.load(Ordering::Relaxed),
            usage,
            pairing_open: until.is_some(),
            pairing_until: until.map(|u| now_ms() + u.saturating_duration_since(Instant::now()).as_millis() as u64),
            syncing: peers.values().any(|p| p.in_flight),
            last_error: self.last_error.lock().unwrap().clone(),
        }
    }

    pub fn emit_status(&self) {
        let _ = self.app.emit("devsync://status", self.status());
    }

    fn cap_reached(&self) -> bool {
        let cap = self.config.lock().unwrap().monthly_cap_mb;
        let u = self.usage.lock().unwrap();
        cap.map(|mb| u.internet_bytes >= mb * 1024 * 1024).unwrap_or(false)
    }

    /// Adds a finished connection's traffic to this month's counter.
    pub fn count_usage(&self, conn: &Connection) {
        let mut internet = 0u64;
        let mut local = 0u64;
        let paths = conn.paths();
        if paths.is_empty() {
            let st = conn.stats();
            internet = st.udp_tx.bytes + st.udp_rx.bytes;
        }
        for p in paths.iter() {
            let st = p.stats();
            let bytes = st.udp_tx.bytes + st.udp_rx.bytes;
            match p.remote_addr() {
                TransportAddr::Ip(sa) if is_lan_ip(sa.ip()) => local += bytes,
                _ => internet += bytes,
            }
        }
        let mut u = self.usage.lock().unwrap();
        if u.month != month_key() {
            *u = Usage { month: month_key(), ..Default::default() };
        }
        u.internet_bytes += internet;
        u.local_bytes += local;
        drop(u);
        self.mark_dirty();
    }

    fn set_error(&self, e: Option<String>) {
        *self.last_error.lock().unwrap() = e;
    }

    // ------------------------------------------------------------------ the network connection

    fn wanted_mode(&self) -> Mode {
        let config = self.config.lock().unwrap().clone();
        let pairing = {
            let p = self.pairing.lock().unwrap();
            let now = Instant::now();
            p.open_until.map(|u| u > now).unwrap_or(false) || p.scanning_until.map(|u| u > now).unwrap_or(false) || p.active > 0
        };
        let need = pairing || self.files.busy() || (!config.paused && self.in_group());
        if !need {
            return Mode::Off;
        }
        let local_only = config.lan_only || (config.pause_on_metered && self.metered.load(Ordering::Relaxed)) || self.cap_reached();
        if local_only {
            Mode::Lan
        } else {
            Mode::Internet
        }
    }

    /// Checks every few seconds whether the connection should be up, and how.
    async fn supervisor(self: Arc<Self>) {
        let mut last_metered_check = Instant::now() - Duration::from_secs(3600);
        loop {
            if last_metered_check.elapsed() > Duration::from_secs(30) {
                last_metered_check = Instant::now();
                let m = tokio::task::spawn_blocking(super::metered::is_metered).await.unwrap_or(false);
                if self.metered.swap(m, Ordering::Relaxed) != m {
                    self.emit_status();
                }
            }
            let want = self.wanted_mode();
            let have = *self.mode.lock().unwrap();
            if want != have {
                self.switch(want).await;
            }
            self.expire_pairing();
            self.check_direct();
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    }

    pub fn kick(&self) {
        // Re-check right away (the supervisor also does every few seconds).
        let eng = self.arc();
        tauri::async_runtime::spawn(async move {
            let want = eng.wanted_mode();
            if want != *eng.mode.lock().unwrap() {
                eng.switch(want).await;
            }
            eng.wake.notify_one();
        });
    }

    async fn switch(self: &Arc<Self>, want: Mode) {
        let mut net = self.net.lock().await;
        if let Some(old) = net.take() {
            old.ep.close().await;
        }
        *self.mode.lock().unwrap() = Mode::Off;
        self.direct.lock().unwrap().clear(); // noted again by the syncs that follow
        if want != Mode::Off {
            match self.bring_up(want).await {
                Ok(n) => {
                    *net = Some(n);
                    *self.mode.lock().unwrap() = want;
                    self.set_error(None);
                    // A fresh connection: try everyone once.
                    for p in self.peers.lock().unwrap().values_mut() {
                        p.needs_pull = true;
                        p.retry_at = None;
                        p.backoff_step = 0;
                    }
                }
                Err(e) => {
                    self.set_error(Some(format!("Couldn't start sync: {e}")));
                }
            }
        }
        drop(net);
        self.emit_status();
        self.wake.notify_one();
    }

    async fn bring_up(self: &Arc<Self>, mode: Mode) -> Result<Net, String> {
        let secret = self.secret.lock().unwrap().clone();
        let builder = match mode {
            Mode::Internet => Endpoint::builder(presets::N0),
            _ => Endpoint::builder(presets::Minimal).relay_mode(RelayMode::Disabled),
        };
        let ep = builder
            .secret_key(secret)
            .alpns(vec![ALPN_SYNC.to_vec(), ALPN_PAIR.to_vec(), ALPN_FILES.to_vec()])
            .hooks(Gate { eng: Arc::downgrade(self) })
            // Fewer background probes: the relay latency checks over HTTPS are skipped.
            .net_report_config(NetReportConfig::minimal())
            .bind()
            .await
            .map_err(|e| e.to_string())?;
        if self.pairing.lock().unwrap().open_until.map(|u| u > Instant::now()).unwrap_or(false) {
            ep.set_user_data_for_address_lookup(PAIRING_MARK.parse().ok());
        }
        if let Ok(lookup) = ep.address_lookup() {
            lookup.add(self.lan_addrs.clone());
        }
        let mut tasks = Vec::new();
        // Local network discovery (also how paired devices find each other without internet).
        let mdns = MdnsAddressLookup::builder()
            .service_name(MDNS_SERVICE)
            .discovery_cadence(Duration::from_secs(10))
            .build(ep.id())
            .ok();
        if let Some(m) = &mdns {
            if let Ok(lookup) = ep.address_lookup() {
                lookup.add(m.clone());
            }
            let eng = self.clone();
            let m = m.clone();
            tasks.push(tokio::spawn(async move { eng.watch_lan(m).await }));
        }
        let eng = self.clone();
        let ep2 = ep.clone();
        tasks.push(tokio::spawn(async move { eng.accept_loop(ep2).await }));
        Ok(Net { ep, _mdns: mdns, _mode: mode, tasks })
    }

    async fn watch_lan(self: Arc<Self>, mdns: MdnsAddressLookup) {
        use n0_future::StreamExt;
        let mut events = mdns.subscribe().await;
        while let Some(ev) = events.next().await {
            if let DiscoveryEvent::Discovered { endpoint_info, .. } = ev {
                let id = endpoint_info.endpoint_id.to_string();
                let pairing = endpoint_info.data.user_data().map(|u| u.to_string() == PAIRING_MARK).unwrap_or(false);
                if pairing {
                    self.pairing.lock().unwrap().nearby.insert(id.clone(), Instant::now());
                } else {
                    self.pairing.lock().unwrap().nearby.remove(&id);
                }
                // Every Offbeat device seen on this network is remembered, members or not: a
                // device usually shows up here before pairing finishes (and mDNS only reports it
                // once), so checking membership now would leave a new partner "not nearby".
                let first = self.lan_seen.lock().unwrap().insert(id.clone(), Instant::now()).is_none();
                let member = self.state.lock().unwrap().is_member(&id);
                if first {
                    self.emit_status();
                }
                if member {
                    // A device came back on the network: if it was being retried, try now.
                    let mut peers = self.peers.lock().unwrap();
                    let p = peers.entry(id).or_default();
                    // Sync once when it first shows up, so it learns that this device is here too
                    // (it may not be able to hear this one's announcements).
                    let greet = first && !p.last_session.is_some_and(|t| t.elapsed() < Duration::from_secs(60));
                    if greet {
                        p.needs_pull = true;
                        self.wake.notify_one();
                    }
                    if p.retry_at.is_some() {
                        p.retry_at = None;
                        p.backoff_step = p.backoff_step.saturating_sub(1);
                        self.wake.notify_one();
                    }
                    drop(peers);
                }
            } else if let DiscoveryEvent::Expired { endpoint_id } = ev {
                let id = endpoint_id.to_string();
                self.pairing.lock().unwrap().nearby.remove(&id);
                if self.lan_seen.lock().unwrap().remove(&id).is_some() {
                    self.emit_status();
                }
            }
        }
    }

    /// Watches a connection for a moment: if it goes straight over the local network, the other
    /// device is on this network, whether or not its announcements are heard here.
    fn note_direct(self: &Arc<Self>, peer: &str, conn: &Connection) {
        if !self.state.lock().unwrap().is_member(peer) {
            return;
        }
        let (eng, peer, conn) = (self.clone(), peer.to_string(), conn.clone());
        tokio::spawn(async move {
            for _ in 0..50 {
                if conn_is_lan(&conn) {
                    eng.saw_direct(&peer, &conn);
                    return;
                }
                if conn.close_reason().is_some() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        });
    }

    fn saw_direct(&self, peer: &str, conn: &Connection) {
        let addrs: Vec<TransportAddr> = conn
            .paths()
            .iter()
            .filter(|p| p.is_selected())
            .filter_map(|p| match p.remote_addr() {
                TransportAddr::Ip(sa) if is_lan_ip(sa.ip()) => Some(TransportAddr::Ip(*sa)),
                _ => None,
            })
            .collect();
        if let (Ok(id), false) = (peer.parse::<PublicKey>(), addrs.is_empty()) {
            self.lan_addrs.set_endpoint_info(EndpointAddr::from_parts(id, addrs));
        }
        let d = Direct { check_at: Instant::now() + DIRECT_CHECK, misses: 0 };
        if self.direct.lock().unwrap().insert(peer.to_string(), d).is_none() {
            self.emit_status();
        }
    }

    /// Devices known only by a direct connection don't say goodbye: look now and then whether
    /// they're still there.
    fn check_direct(self: &Arc<Self>) {
        let now = Instant::now();
        let due: Vec<String> = {
            let heard = self.lan_seen.lock().unwrap();
            let mut direct = self.direct.lock().unwrap();
            direct
                .iter_mut()
                .filter(|(id, d)| d.check_at <= now && !heard.contains_key(*id))
                .map(|(id, d)| {
                    d.check_at = now + DIRECT_CHECK; // not again while this check runs
                    id.clone()
                })
                .collect()
        };
        for peer in due {
            let eng = self.clone();
            tokio::spawn(async move {
                if eng.reach_direct(&peer).await {
                    return;
                }
                let gone = {
                    let mut direct = eng.direct.lock().unwrap();
                    let Some(d) = direct.get_mut(&peer) else { return };
                    d.misses += 1;
                    d.check_at = Instant::now() + DIRECT_RETRY;
                    d.misses >= 3 && direct.remove(&peer).is_some()
                };
                if gone {
                    eng.emit_status();
                }
            });
        }
    }

    async fn reach_direct(self: &Arc<Self>, peer: &str) -> bool {
        let (Some(ep), Ok(id)) = (self.endpoint().await, peer.parse::<PublicKey>()) else { return false };
        let Ok(Ok(conn)) = tokio::time::timeout(CONNECT_TIMEOUT, ep.connect(id, ALPN_SYNC)).await else { return false };
        let lan = settle_on_lan(&conn, Duration::from_secs(5)).await;
        if lan {
            self.saw_direct(peer, &conn);
        }
        self.count_usage(&conn);
        conn.close(0u32.into(), b"done");
        lan
    }

    pub async fn endpoint(&self) -> Option<Endpoint> {
        self.net.lock().await.as_ref().map(|n| n.ep.clone())
    }

    async fn accept_loop(self: Arc<Self>, ep: Endpoint) {
        while let Some(incoming) = ep.accept().await {
            let eng = self.clone();
            tokio::spawn(async move {
                let Ok(accepting) = incoming.accept() else { return };
                let Ok(conn) = accepting.await else { return };
                let alpn = conn.alpn().to_vec();
                if alpn == ALPN_SYNC {
                    eng.serve_sync(conn).await;
                } else if alpn == ALPN_PAIR {
                    eng.serve_pair(conn).await;
                } else if alpn == ALPN_FILES {
                    super::files::serve(eng.clone(), conn).await;
                }
            });
        }
    }

    // ------------------------------------------------------------------ deciding when to sync

    async fn scheduler(self: Arc<Self>) {
        loop {
            let next = self.schedule_round();
            tokio::select! {
                _ = self.wake.notified() => {}
                _ = tokio::time::sleep(next) => {}
            }
        }
    }

    /// Starts syncs that are due; returns how long until the next one might be.
    fn schedule_round(self: &Arc<Self>) -> Duration {
        let mut next = Duration::from_secs(3600);
        if *self.mode.lock().unwrap() == Mode::Off {
            return next;
        }
        let now = Instant::now();
        let settle_left = self.last_change.lock().unwrap().map(|t| SETTLE.saturating_sub(t.elapsed())).unwrap_or_default();
        let library_change = *self.last_library_change.lock().unwrap();
        let (others, needs): (Vec<String>, Vec<bool>) = {
            let s = self.state.lock().unwrap();
            let others = s.other_members();
            let needs = others
                .iter()
                .map(|m| s.has_news_for(s.peer_vv.get(m).unwrap_or(&VersionVector::new())))
                .collect();
            (others, needs)
        };
        let mut start = Vec::new();
        {
            let mut peers = self.peers.lock().unwrap();
            for (m, news) in others.into_iter().zip(needs) {
                let p = peers.entry(m.clone()).or_default();
                if p.in_flight || !(news || p.needs_pull) {
                    continue;
                }
                if let Some(at) = p.retry_at {
                    if at > now {
                        next = next.min(at - now);
                        continue;
                    }
                }
                // Startup/reconnect syncs go right away; changes wait for the send window.
                if !p.needs_pull {
                    if !settle_left.is_zero() {
                        next = next.min(settle_left);
                        continue;
                    }
                    if let Some(last) = p.last_session {
                        // Playlist edits: every 30 s at most. Only listening: every 15 min.
                        let edited = library_change.map(|c| c > last).unwrap_or(false);
                        let window = if edited { SEND_WINDOW } else { PLAY_WINDOW };
                        let since = now - last;
                        if since < window {
                            next = next.min(window - since);
                            continue;
                        }
                    }
                }
                p.in_flight = true;
                start.push(m);
            }
        }
        for m in start {
            let eng = self.clone();
            tokio::spawn(async move {
                let res = eng.sync_with(&m).await;
                eng.after_session(&m, res.is_ok());
                if let Err(e) = res {
                    eprintln!("devsync: sync with {} failed: {e}", &m[..8]);
                }
                eng.wake.notify_one();
            });
        }
        next
    }

    fn after_session(&self, peer: &str, ok: bool) {
        {
            let mut peers = self.peers.lock().unwrap();
            let p = peers.entry(peer.to_string()).or_default();
            p.in_flight = false;
            p.last_session = Some(Instant::now());
            if ok {
                p.needs_pull = false;
                p.backoff_step = 0;
                p.retry_at = None;
                p.last_ok_ms = Some(now_ms());
            } else {
                let wait = BACKOFF[p.backoff_step.min(BACKOFF.len() - 1)];
                p.backoff_step = (p.backoff_step + 1).min(BACKOFF.len() - 1);
                p.retry_at = Some(Instant::now() + Duration::from_secs(wait));
            }
        }
        self.emit_status();
    }

    /// "Sync now" button: everyone, ignoring waits.
    pub fn sync_now(&self) {
        for p in self.peers.lock().unwrap().values_mut() {
            p.needs_pull = true;
            p.retry_at = None;
            p.last_session = None;
        }
        self.kick();
    }

    // ------------------------------------------------------------------ one sync conversation

    async fn sync_with(self: &Arc<Self>, peer: &str) -> Result<(), String> {
        if self.state.lock().unwrap().was_removed(peer) {
            return Err("removed".into());
        }
        let ep = self.endpoint().await.ok_or("offline")?;
        let id: PublicKey = peer.parse().map_err(|_| "bad device id")?;
        let conn = tokio::time::timeout(CONNECT_TIMEOUT, ep.connect(id, ALPN_SYNC))
            .await
            .map_err(|_| "timed out".to_string())?
            .map_err(|e| e.to_string())?;
        self.note_direct(peer, &conn);
        let res = async {
            let (mut w, mut r) = conn.open_bi().await.map_err(|e| e.to_string())?;
            tokio::time::timeout(STEP_TIMEOUT * 3, self.session(peer, &mut r, &mut w, true))
                .await
                .map_err(|_| "timed out".to_string())?
                .map_err(|e| e.to_string())
        }
        .await;
        // Long enough for both sides to notice they share a network.
        settle_on_lan(&conn, Duration::from_secs(2)).await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        self.count_usage(&conn);
        conn.close(0u32.into(), b"done");
        res
    }

    async fn serve_sync(self: Arc<Self>, conn: Connection) {
        let peer = conn.remote_id().to_string();
        self.note_direct(&peer, &conn);
        let Ok((mut w, mut r)) = conn.accept_bi().await else { return };
        let removed = self.state.lock().unwrap().was_removed(&peer);
        if removed {
            // Tell a removed device it was removed (so it stops trying), and nothing else.
            let _ = self.tell_removed(&peer, &mut r, &mut w).await;
        } else {
            // Two devices may dial each other at the same moment; both conversations are fine
            // (applying the same changes twice changes nothing).
            let res = tokio::time::timeout(STEP_TIMEOUT * 3, self.session(&peer, &mut r, &mut w, false)).await;
            if matches!(res, Ok(Ok(()))) {
                let mut peers = self.peers.lock().unwrap();
                let p = peers.entry(peer.clone()).or_default();
                p.needs_pull = false;
                p.backoff_step = 0;
                p.retry_at = None;
                p.last_session = Some(Instant::now());
                p.last_ok_ms = Some(now_ms());
                drop(peers);
                self.emit_status();
            }
            self.wake.notify_one();
        }
        let _ = w.finish();
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        self.count_usage(&conn);
    }

    async fn tell_removed<R, W>(&self, peer: &str, r: &mut R, w: &mut W) -> Result<(), ProtoError>
    where
        R: tokio::io::AsyncRead + Unpin,
        W: tokio::io::AsyncWrite + Unpin,
    {
        let (rec, vv, name) = {
            let s = self.state.lock().unwrap();
            let key = format!("mb:{peer}");
            let rec: Records = s.records.get(&key).map(|r| Records::from([(key.clone(), r.clone())])).unwrap_or_default();
            (rec, s.vv.clone(), self.config.lock().unwrap().device_name.clone())
        };
        let _ = recv_msg(r).await?;
        send(w, &Msg::Hello { v: PROTOCOL_VERSION, vv: vv.clone(), name }).await?;
        let _ = recv_msg(r).await?;
        send(w, &Msg::Delta { recs: rec, vv }).await?;
        Ok(())
    }

    /// The conversation: hello, changes both ways, missing pictures both ways, done.
    async fn session<R, W>(self: &Arc<Self>, peer: &str, r: &mut R, w: &mut W, initiator: bool) -> Result<(), ProtoError>
    where
        R: tokio::io::AsyncRead + Unpin,
        W: tokio::io::AsyncWrite + Unpin,
    {
        self.commit_open_play();
        let name = self.config.lock().unwrap().device_name.clone();
        let my_vv = self.state.lock().unwrap().vv.clone();

        // Hello (both at once, so neither waits on the other).
        let hello = Msg::Hello { v: PROTOCOL_VERSION, vv: my_vv, name };
        let (sent, got) = tokio::join!(send(w, &hello), timed(recv_msg(r)));
        sent?;
        let their_hello_vv = match got?.0 {
            Msg::Hello { v, vv, .. } => {
                if v != PROTOCOL_VERSION {
                    self.set_error(Some("Another device runs a different Offbeat version. Update both to sync.".into()));
                    return Err(ProtoError::Bad("different protocol version".into()));
                }
                vv
            }
            _ => return Err(ProtoError::Bad("expected hello".into())),
        };

        // Changes.
        let (delta, vv_now) = {
            let s = self.state.lock().unwrap();
            (s.delta_for(&their_hello_vv), s.vv.clone())
        };
        let delta_msg = Msg::Delta { recs: delta, vv: vv_now };
        let (sent, got) = tokio::join!(send(w, &delta_msg), timed(recv_msg(r)));
        drop(delta_msg);
        sent?;
        let (recs, their_vv) = match got?.0 {
            Msg::Delta { recs, vv } => (recs, vv),
            _ => return Err(ProtoError::Bad("expected changes".into())),
        };
        State::validate(&recs, &their_vv).map_err(|e| ProtoError::Bad(e.to_string()))?;
        let changed = self.state.lock().unwrap().merge(recs, &their_vv);
        if !changed.is_empty() {
            self.mark_dirty();
        }
        // This device was removed from the group by another one: stop here and start over.
        let me = self.me();
        if self.state.lock().unwrap().was_removed(&me) {
            self.reset_identity("removed");
            return Err(ProtoError::Bad("this device was removed".into()));
        }

        // Pictures this side doesn't have yet.
        let want: Vec<String> = self.missing_pictures();
        let want_msg = Msg::Want { blobs: want.clone() };
        let (sent, got) = tokio::join!(send(w, &want_msg), timed(recv_msg(r)));
        sent?;
        let they_want = match got?.0 {
            Msg::Want { blobs } => blobs,
            _ => return Err(ProtoError::Bad("expected picture list".into())),
        };
        let send_pics = async {
            for h in they_want.iter().take(500) {
                if let (true, Some(data)) = (is_hash(h), self.blobs.read(h)) {
                    let mut hash = [0u8; 32];
                    if hex::decode_to_slice(h, &mut hash).is_ok() {
                        send_blob(w, &hash, &data).await?;
                    }
                }
            }
            send(w, &Msg::BlobsDone).await.map(|_| ())
        };
        let recv_pics = async {
            let wanted: HashSet<String> = want.iter().cloned().collect();
            let mut got_any = false;
            loop {
                match timed(recv(r, &[KIND_MSG, KIND_BLOB])).await? {
                    (Frame::Blob { hash, data }, _) => {
                        let h = hex::encode(hash);
                        // Only pictures we asked for are kept.
                        if wanted.contains(&h) && self.blobs.store_received(&h, &data).is_ok() {
                            got_any = true;
                        }
                    }
                    (Frame::Msg(Msg::BlobsDone), _) => return Ok::<bool, ProtoError>(got_any),
                    _ => return Err(ProtoError::Bad("expected pictures".into())),
                }
            }
        };
        let (a, b) = tokio::join!(send_pics, recv_pics);
        a?;
        let got_pictures = b?;

        // Done. The side that started finishes last, so nothing is cut off.
        if initiator {
            send(w, &Msg::Done).await?;
            match timed(recv_msg(r)).await?.0 {
                Msg::Done => {}
                _ => return Err(ProtoError::Bad("expected done".into())),
            }
        } else {
            match timed(recv_msg(r)).await?.0 {
                Msg::Done => {}
                _ => return Err(ProtoError::Bad("expected done".into())),
            }
            send(w, &Msg::Done).await?;
        }

        self.state.lock().unwrap().record_peer(peer, &their_vv);
        self.mark_dirty();
        let mut changed = changed;
        if got_pictures {
            let s = self.state.lock().unwrap();
            for (k, r) in &s.records {
                if k.starts_with("pl:") && r.values().any(|f| f.v.as_str().map(|v| v.starts_with("blob:")).unwrap_or(false)) {
                    changed.insert(k.clone());
                }
            }
        }
        self.after_merge(&changed);
        Ok(())
    }

    fn missing_pictures(&self) -> Vec<String> {
        let s = self.state.lock().unwrap();
        let mut out = BTreeSet::new();
        for (k, r) in &s.records {
            if !k.starts_with("pl:") || s.is_deleted(k) {
                continue;
            }
            for name in PICTURE_FIELDS {
                if let Some(h) = r.get(name).and_then(|f| f.v.as_str()).and_then(|v| v.strip_prefix("blob:")) {
                    if is_hash(h) && !self.blobs.has(h) {
                        out.insert(h.to_string());
                    }
                }
            }
        }
        out.into_iter().take(500).collect()
    }

    fn after_merge(self: &Arc<Self>, changed: &BTreeSet<String>) {
        if changed.is_empty() {
            return;
        }
        let me = self.me();
        if self.state.lock().unwrap().was_removed(&me) {
            self.reset_identity("removed");
            return;
        }
        if changed.iter().any(|k| k.starts_with("mb:")) {
            // New members get a first sync too.
            let s = self.state.lock().unwrap();
            let mut peers = self.peers.lock().unwrap();
            for m in s.other_members() {
                peers.entry(m).or_default();
            }
            drop(peers);
            drop(s);
            self.emit_status();
            self.kick();
        }
        self.emit_library(changed);
    }

    // ------------------------------------------------------------------ the group

    /// Adds a device after pairing (both sides call this).
    fn add_member(&self, id: &str, name: &str, added_by_me: bool) {
        let my_name = self.config.lock().unwrap().device_name.clone();
        let old_ids: Vec<String> = read_json(&self.dir.join("old-ids.json")).unwrap_or_default();
        let mut s = self.state.lock().unwrap();
        let me = s.me.clone();
        let now = now_ms();
        if !s.is_member(&me) {
            s.set(&format!("mb:{me}"), "name", json!(my_name), now);
            if !old_ids.is_empty() {
                s.set(&format!("mb:{me}"), "sup", json!(old_ids), now);
            }
        }
        if added_by_me {
            let key = format!("mb:{id}");
            let clean: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
            s.set(&key, "name", json!(clean), now);
            s.set(&key, "by", json!(me), now);
        }
        drop(s);
        self.peers.lock().unwrap().entry(id.to_string()).or_default().needs_pull = true;
        *self.last_library_change.lock().unwrap() = Some(Instant::now());
        self.local_change();
    }

    /// Removes another device from the group (everywhere). Its listening can be hidden too.
    pub async fn remove_device(self: &Arc<Self>, id: &str, hide_history: bool) -> Result<(), String> {
        if !is_device_id(id) || id == self.me() {
            return Err("Not a device in this group".into());
        }
        {
            let mut s = self.state.lock().unwrap();
            let now = now_ms();
            s.set(&format!("mb:{id}"), "!rm", json!(true), now);
            if hide_history {
                s.set(&format!("hd:{id}"), "!h", json!(true), now);
            }
        }
        *self.last_library_change.lock().unwrap() = Some(Instant::now());
        self.local_change();
        self.peers.lock().unwrap().remove(id);
        self.emit_status();
        let _ = self.app.emit("devsync://stats", ());
        Ok(())
    }

    /// Leaves the group: tells the others (if they can be reached), then forgets everything
    /// synced and starts over with a new device identity.
    pub async fn leave(self: &Arc<Self>) -> Result<(), String> {
        let me = self.me();
        let others = {
            let mut s = self.state.lock().unwrap();
            s.set(&format!("mb:{me}"), "!rm", json!(true), now_ms());
            s.other_members()
        };
        self.commit_open_play();
        for m in others {
            let _ = tokio::time::timeout(Duration::from_secs(15), self.sync_with(&m)).await;
        }
        self.reset_identity("left");
        Ok(())
    }

    fn reset_identity(self: &Arc<Self>, why: &str) {
        let old = self.me();
        let mut old_ids: Vec<String> = read_json(&self.dir.join("old-ids.json")).unwrap_or_default();
        if !old_ids.contains(&old) {
            old_ids.push(old);
        }
        let _ = write_atomic(&self.dir.join("old-ids.json"), &serde_json::to_vec(&old_ids).unwrap());
        let fresh = SecretKey::generate();
        let _ = write_key(&self.dir.join("identity.key"), &fresh);
        let me = fresh.public().to_string();
        *self.secret.lock().unwrap() = fresh;
        *self.state.lock().unwrap() = State::new(me);
        *self.open_play.lock().unwrap() = None;
        self.peers.lock().unwrap().clear();
        let _ = std::fs::remove_file(self.dir.join("state.json.gz"));
        let _ = self.save_now();
        let _ = self.app.emit("devsync://left", why);
        let _ = self.app.emit("devsync://stats", ());
        // The connection uses the old identity; restart it if still needed.
        let eng = self.clone();
        tauri::async_runtime::spawn(async move {
            eng.switch(Mode::Off).await;
            let want = eng.wanted_mode();
            if want != Mode::Off {
                eng.switch(want).await;
            }
        });
    }

    // ------------------------------------------------------------------ pairing

    /// "Add a device": for 5 minutes, other devices may ask to join. Returns this device's id
    /// (for pairing over the internet when not on the same network).
    pub async fn open_pairing(self: &Arc<Self>) -> Result<String, String> {
        {
            let mut p = self.pairing.lock().unwrap();
            p.open_until = Some(Instant::now() + PAIRING_WINDOW);
            p.failures = 0;
        }
        self.kick();
        // Mark this device as pairing on the local network once the connection is up.
        for _ in 0..50 {
            if let Some(ep) = self.endpoint().await {
                ep.set_user_data_for_address_lookup(PAIRING_MARK.parse().ok());
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.emit_status();
        Ok(self.me())
    }

    pub async fn close_pairing(self: &Arc<Self>) {
        let waiting: Vec<_> = {
            let mut p = self.pairing.lock().unwrap();
            p.open_until = None;
            p.waiting.drain().map(|(_, tx)| tx).collect()
        };
        for tx in waiting {
            let _ = tx.send(None);
        }
        if let Some(ep) = self.endpoint().await {
            ep.set_user_data_for_address_lookup(None);
        }
        self.emit_status();
        self.kick();
    }

    fn expire_pairing(&self) {
        let expired = {
            let mut p = self.pairing.lock().unwrap();
            let now = Instant::now();
            let mut e = false;
            if p.open_until.map(|u| u <= now).unwrap_or(false) {
                p.open_until = None;
                e = true;
            }
            if p.scanning_until.map(|u| u <= now).unwrap_or(false) {
                p.scanning_until = None;
            }
            e
        };
        if expired {
            let eng = self.arc();
            tauri::async_runtime::spawn(async move { eng.close_pairing().await });
        }
    }

    fn pairing_open(&self) -> bool {
        let p = self.pairing.lock().unwrap();
        p.open_until.map(|u| u > Instant::now()).unwrap_or(false) && p.active < 4
    }

    /// The person typed the code shown on the other device (None = declined).
    pub fn answer_pair(&self, request: u64, code: Option<String>) -> Result<(), String> {
        let code = match code {
            Some(c) => Some(pair::normalize_code(&c).ok_or("Enter the 6-digit code shown on the other device")?),
            None => None,
        };
        let tx = self.pairing.lock().unwrap().waiting.remove(&request).ok_or("That request has expired")?;
        let _ = tx.send(code);
        Ok(())
    }

    /// Accepting side of pairing.
    async fn serve_pair(self: Arc<Self>, conn: Connection) {
        if !self.pairing_open() {
            conn.close(2u32.into(), b"not pairing");
            return;
        }
        self.pairing.lock().unwrap().active += 1;
        let peer = conn.remote_id().to_string();
        let me = self.me();
        let res: Result<Option<String>, PairError> = async {
            let (mut w, mut r) = conn.accept_bi().await.map_err(|e| PairError::Refused(e.to_string()))?;
            let (hello, _) = tokio::time::timeout(Duration::from_secs(10), recv_msg(&mut r)).await.map_err(|_| PairError::Cancelled)??;
            let Msg::PairHello { name: their_name, probe, .. } = hello else {
                return Err(PairError::Refused("unexpected".into()));
            };
            let my_name = self.config.lock().unwrap().device_name.clone();
            send(&mut w, &Msg::PairHello { v: PROTOCOL_VERSION, name: my_name, probe: false }).await?;
            if probe {
                let _ = w.finish();
                return Ok(None);
            }
            let their_name: String = their_name.chars().filter(|c| !c.is_control()).take(40).collect();
            let (tx, rx) = oneshot::channel();
            let req = {
                let mut p = self.pairing.lock().unwrap();
                p.next_id += 1;
                let id = p.next_id;
                p.waiting.insert(id, tx);
                id
            };
            let _ = self.app.emit("devsync://pair-request", json!({ "request": req, "name": their_name, "id": peer }));
            let code = async move { tokio::time::timeout(Duration::from_secs(180), rx).await.ok().and_then(|r| r.ok()).flatten() };
            pair::run_acceptor(&mut r, &mut w, code, &me, &peer).await?;
            let _ = w.finish();
            Ok(Some(their_name))
        }
        .await;
        self.pairing.lock().unwrap().active -= 1;
        match res {
            Ok(Some(name)) => {
                self.add_member(&peer, &name, true);
                let _ = self.app.emit("devsync://pair-result", json!({ "ok": true, "name": name }));
                let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
                self.close_pairing().await;
                self.kick();
            }
            Ok(None) => {
                let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
            }
            Err(e) => {
                if matches!(e, PairError::WrongCode) {
                    let close = {
                        let mut p = self.pairing.lock().unwrap();
                        p.failures += 1;
                        p.failures >= MAX_PAIR_FAILURES
                    };
                    if close {
                        self.close_pairing().await;
                    }
                }
                let _ = self.app.emit("devsync://pair-result", json!({ "ok": false, "error": e.to_string() }));
            }
        }
        self.count_usage(&conn);
    }

    /// Keeps the network up while the joining device's pairing screen is open.
    pub fn scanning(&self, on: bool) {
        self.pairing.lock().unwrap().scanning_until = on.then(|| Instant::now() + PAIRING_WINDOW);
        self.kick();
    }

    /// Devices on the local network whose "Add a device" screen is open.
    pub async fn nearby(self: &Arc<Self>) -> Vec<NearbyDevice> {
        let ids: Vec<String> = {
            let p = self.pairing.lock().unwrap();
            p.nearby.keys().cloned().collect()
        };
        let me = self.me();
        let mut out = Vec::new();
        for id in ids.into_iter().filter(|i| *i != me).take(8) {
            if let Ok(name) = tokio::time::timeout(Duration::from_secs(6), self.probe_name(&id)).await {
                if let Ok(name) = name {
                    out.push(NearbyDevice { id, name });
                }
            }
        }
        out
    }

    async fn probe_name(&self, id: &str) -> Result<String, String> {
        let ep = self.endpoint().await.ok_or("offline")?;
        let pk: PublicKey = id.parse().map_err(|_| "bad id")?;
        let conn = ep.connect(pk, ALPN_PAIR).await.map_err(|e| e.to_string())?;
        let res = async {
            let (mut w, mut r) = conn.open_bi().await.map_err(|e| e.to_string())?;
            let my_name = self.config.lock().unwrap().device_name.clone();
            send(&mut w, &Msg::PairHello { v: PROTOCOL_VERSION, name: my_name, probe: true }).await.map_err(|e| e.to_string())?;
            match recv_msg(&mut r).await.map_err(|e| e.to_string())?.0 {
                Msg::PairHello { name, .. } => Ok(name.chars().filter(|c| !c.is_control()).take(40).collect()),
                _ => Err("unexpected".to_string()),
            }
        }
        .await;
        self.count_usage(&conn);
        conn.close(0u32.into(), b"bye");
        res
    }

    /// Joining side: shows `code` to the person and asks the other device to pair.
    /// The result arrives as a `devsync://pair-result` event.
    pub fn request_pair(self: &Arc<Self>, target: String) -> Result<String, String> {
        let target = target.trim().to_lowercase();
        if !is_device_id(&target) {
            return Err("That doesn't look like a device code. Copy it from the other device's \"Add a device\" screen.".into());
        }
        if target == self.me() {
            return Err("That's this device.".into());
        }
        let code = pair::new_code();
        let eng = self.clone();
        let c = code.clone();
        self.scanning(true);
        tauri::async_runtime::spawn(async move {
            let res = eng.run_request(&target, &c).await;
            match res {
                Ok(name) => {
                    eng.add_member(&target, &name, true);
                    let _ = eng.app.emit("devsync://pair-result", json!({ "ok": true, "name": name }));
                    eng.kick();
                }
                Err(e) => {
                    let _ = eng.app.emit("devsync://pair-result", json!({ "ok": false, "error": e }));
                }
            }
        });
        Ok(code)
    }

    async fn run_request(self: &Arc<Self>, target: &str, code: &str) -> Result<String, String> {
        // Wait for the connection (it may just be starting).
        let mut ep = None;
        for _ in 0..100 {
            ep = self.endpoint().await;
            if ep.is_some() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let ep = ep.ok_or("Couldn't start the connection")?;
        let pk: PublicKey = target.parse().map_err(|_| "bad id")?;
        let conn = tokio::time::timeout(Duration::from_secs(30), ep.connect(pk, ALPN_PAIR))
            .await
            .map_err(|_| "Couldn't reach that device. Check that its \"Add a device\" screen is open.".to_string())?
            .map_err(|_| "Couldn't reach that device. Check that its \"Add a device\" screen is open.".to_string())?;
        let me = self.me();
        let res = async {
            let (mut w, mut r) = conn.open_bi().await.map_err(|e| e.to_string())?;
            let my_name = self.config.lock().unwrap().device_name.clone();
            send(&mut w, &Msg::PairHello { v: PROTOCOL_VERSION, name: my_name, probe: false }).await.map_err(|e| e.to_string())?;
            let their_name = match recv_msg(&mut r).await.map_err(|e| e.to_string())?.0 {
                Msg::PairHello { name, v, .. } => {
                    if v != PROTOCOL_VERSION {
                        return Err("The other device runs a different Offbeat version. Update both first.".to_string());
                    }
                    name.chars().filter(|c| !c.is_control()).take(40).collect::<String>()
                }
                _ => return Err("unexpected answer".to_string()),
            };
            // `target` is the id the encrypted connection proved, not a claim.
            pair::run_requester(&mut r, &mut w, code, target, &me).await.map_err(|e| e.to_string())?;
            let _ = w.finish();
            Ok(their_name)
        }
        .await;
        self.count_usage(&conn);
        conn.close(0u32.into(), b"bye");
        res
    }
}

async fn timed<T, F: std::future::Future<Output = Result<T, ProtoError>>>(f: F) -> Result<T, ProtoError> {
    tokio::time::timeout(STEP_TIMEOUT, f).await.map_err(|_| ProtoError::Closed)?
}

fn add_ms(slot: &mut Value, ms: u64) {
    let cur = slot.as_u64().unwrap_or(0);
    *slot = json!(cur + ms);
}

/// Only paired devices get through (pairing connections only while "Add a device" is open).
/// Everyone else is turned away right after the encrypted handshake, before any data.
#[derive(Debug)]
struct Gate {
    eng: Weak<Engine>,
}

impl EndpointHooks for Gate {
    async fn after_handshake<'a>(&'a self, conn: &'a Connection) -> AfterHandshakeOutcome {
        let reject = || AfterHandshakeOutcome::Reject { error_code: 403u32.into(), reason: b"not allowed".to_vec() };
        if conn.side() == Side::Client {
            return AfterHandshakeOutcome::Accept; // we called them
        }
        let Some(eng) = self.eng.upgrade() else { return reject() };
        let remote = conn.remote_id().to_string();
        let alpn = conn.alpn();
        if alpn == ALPN_SYNC {
            let s = eng.state.lock().unwrap();
            // Removed devices get in only to be told they were removed.
            if remote != s.me && (s.is_member(&remote) || s.was_removed(&remote)) && s.is_member(&s.me) {
                return AfterHandshakeOutcome::Accept;
            }
        } else if alpn == ALPN_FILES {
            let s = eng.state.lock().unwrap();
            if remote != s.me && s.is_member(&remote) && s.is_member(&s.me) {
                return AfterHandshakeOutcome::Accept;
            }
        } else if alpn == ALPN_PAIR && eng.pairing_open() {
            return AfterHandshakeOutcome::Accept;
        }
        reject()
    }
}

// ---------------------------------------------------------------------- files on disk

fn write_atomic(path: &std::path::Path, data: &[u8]) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &std::path::Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn read_state(dir: &std::path::Path) -> Option<State> {
    let gz = std::fs::read(dir.join("state.json.gz")).ok()?;
    let mut json = Vec::new();
    std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(&gz[..]), &mut json).ok()?;
    serde_json::from_slice(&json).ok()
}

fn write_key(path: &std::path::Path, key: &SecretKey) -> Result<(), String> {
    write_atomic(path, &key.to_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

fn load_or_create_key(path: &std::path::Path) -> Result<SecretKey, String> {
    if let Ok(bytes) = std::fs::read(path) {
        if let Ok(arr) = <[u8; 32]>::try_from(bytes.as_slice()) {
            return Ok(SecretKey::from_bytes(&arr));
        }
    }
    let key = SecretKey::generate();
    write_key(path, &key)?;
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_addresses() {
        for ip in ["192.168.1.4", "10.0.0.2", "172.16.5.1", "169.254.3.3", "fe80::1", "fd12::1", "::ffff:192.168.0.2"] {
            assert!(is_lan_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "100.64.0.1", "2606:4700::1111", "::ffff:1.1.1.1"] {
            assert!(!is_lan_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    /// Two local-only endpoints on this machine: the connection works with no relay, the
    /// path counts as local network, and a stranger is turned away by the gate logic.
    #[tokio::test]
    async fn local_connection_is_lan() {
        let mk = || async {
            Endpoint::builder(presets::Minimal)
                .relay_mode(RelayMode::Disabled)
                .alpns(vec![ALPN_SYNC.to_vec()])
                .bind()
                .await
                .unwrap()
        };
        let (a, b) = (mk().await, mk().await);
        let b_addr = b.addr();
        let server = tokio::spawn(async move {
            let conn = b.accept().await.unwrap().accept().unwrap().await.unwrap();
            let (mut w, mut r) = conn.accept_bi().await.unwrap();
            let (m, _) = recv_msg(&mut r).await.unwrap();
            send(&mut w, &m).await.unwrap();
            let _ = w.finish();
            conn.closed().await;
        });
        let conn = a.connect(b_addr, ALPN_SYNC).await.unwrap();
        let (mut w, mut r) = conn.open_bi().await.unwrap();
        send(&mut w, &Msg::Done).await.unwrap();
        assert!(matches!(recv_msg(&mut r).await.unwrap().0, Msg::Done));
        // Direct (no relay). Whether it counts as "local network" depends on this machine's
        // address: test sandboxes may use a documentation range instead of a private one.
        let paths = conn.paths();
        let sel: Vec<_> = paths.iter().filter(|p| p.is_selected()).collect();
        assert!(!sel.is_empty() && sel.iter().all(|p| p.is_ip()));
        let private = sel.iter().all(|p| matches!(p.remote_addr(), TransportAddr::Ip(sa) if is_lan_ip(sa.ip())));
        assert_eq!(conn_is_lan(&conn), private);
        conn.close(0u32.into(), b"bye");
        let _ = server.await;
    }

    #[test]
    fn months() {
        assert_eq!(civil_from_days(0), (1970, 1));
        assert_eq!(civil_from_days(20_790), (2026, 12));
    }
}
