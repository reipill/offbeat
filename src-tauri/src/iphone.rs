//! Sending playlists and songs to foobar2000 mobile on an iPhone (or iPad).
//!
//! foobar2000 mobile has a built-in FTP server (Settings > FTP Server, with write access on). It
//! only runs while that page is open in the app, so a sync is started by hand, over the local
//! network. Everything Offbeat sends goes into one folder inside foobar2000's music folder:
//!
//!   foobar2000 Music Folder/Offbeat/Songs/...            the audio files (one copy each)
//!   foobar2000 Music Folder/Offbeat/Playlists/...         one .m3u8 per playlist, in Offbeat's folders
//!   foobar2000 Music Folder/Offbeat/.offbeat-sync.json    what Offbeat put there last time
//!
//! The app (TypeScript) decides what to send; this file only speaks FTP. Songs already on the
//! phone with the same size are skipped; anything Offbeat sent before that's no longer wanted is
//! deleted (only inside the Offbeat folder, and only files Offbeat itself listed).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::TcpStream;
use tokio::time::timeout;

const STEP: Duration = Duration::from_secs(20);
const MANIFEST: &str = ".offbeat-sync.json";
const OUR_FOLDER: &str = "Offbeat";

static CANCEL: AtomicBool = AtomicBool::new(false);
static RUNNING: AtomicBool = AtomicBool::new(false);

// ---------------------------------------------------------------------- a small FTP client

struct Ftp {
    r: BufReader<OwnedReadHalf>,
    w: OwnedWriteHalf,
    /// The phone's address (data connections go here, whatever address the server reports).
    ip: IpAddr,
}

struct Reply {
    code: u16,
    text: String,
}

impl Reply {
    fn ok(&self) -> bool {
        (200..400).contains(&self.code)
    }
}

fn err(r: &Reply) -> String {
    format!("{} {}", r.code, r.text.trim())
}

impl Ftp {
    async fn connect(addr: SocketAddr) -> Result<Ftp, String> {
        let s = timeout(Duration::from_secs(8), TcpStream::connect(addr))
            .await
            .map_err(|_| "The iPhone didn't answer. Is foobar2000's FTP server page open, and is the phone on this Wi-Fi?".to_string())?
            .map_err(|e| format!("Couldn't reach the iPhone: {e}. Is foobar2000's FTP server running?"))?;
        let _ = s.set_nodelay(true);
        let (r, w) = s.into_split();
        let mut f = Ftp { r: BufReader::new(r), w, ip: addr.ip() };
        let hello = f.read().await?;
        if hello.code != 220 {
            return Err(format!("Unexpected greeting from the iPhone: {}", err(&hello)));
        }
        Ok(f)
    }

    async fn read(&mut self) -> Result<Reply, String> {
        let mut line = String::new();
        let mut text = String::new();
        let n = timeout(STEP, self.r.read_line(&mut line)).await.map_err(|_| "The iPhone stopped answering.".to_string())?.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("The iPhone closed the connection (did foobar2000 leave the FTP server page?).".into());
        }
        let code: u16 = line.get(0..3).and_then(|c| c.parse().ok()).ok_or_else(|| format!("Garbled reply: {line}"))?;
        text.push_str(line.get(4..).unwrap_or(""));
        // Multi-line reply: "123-..." up to "123 ...".
        if line.as_bytes().get(3) == Some(&b'-') {
            let end = format!("{code} ");
            loop {
                let mut l = String::new();
                let n = timeout(STEP, self.r.read_line(&mut l)).await.map_err(|_| "The iPhone stopped answering.".to_string())?.map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                text.push_str(&l);
                if l.starts_with(&end) {
                    break;
                }
            }
        }
        Ok(Reply { code, text })
    }

    async fn cmd(&mut self, c: &str) -> Result<Reply, String> {
        timeout(STEP, self.w.write_all(format!("{c}\r\n").as_bytes()))
            .await
            .map_err(|_| "The iPhone stopped answering.".to_string())?
            .map_err(|e| e.to_string())?;
        self.read().await
    }

    async fn login(&mut self, user: &str, pass: &str) -> Result<(), String> {
        let r = self.cmd(&format!("USER {user}")).await?;
        let r = if r.code == 331 { self.cmd(&format!("PASS {pass}")).await? } else { r };
        if r.code != 230 && r.code != 202 {
            return Err(format!("The iPhone didn't accept the user name or password ({}). Check them on foobar2000's FTP server page.", err(&r)));
        }
        let r = self.cmd("TYPE I").await?;
        if !r.ok() {
            return Err(format!("Binary mode refused: {}", err(&r)));
        }
        // File names are UTF-8 (Chinese, Japanese...). Without this the server read them in an
        // older encoding: some names were refused, others saved as just their punctuation.
        let _ = self.cmd("OPTS UTF8 ON").await;
        Ok(())
    }

    /// Opens a passive data connection (EPSV, falling back to PASV).
    async fn data(&mut self) -> Result<TcpStream, String> {
        let r = self.cmd("EPSV").await?;
        let port = if r.code == 229 {
            // "Entering Extended Passive Mode (|||port|)"
            r.text.split('|').filter_map(|p| p.trim().parse::<u16>().ok()).next()
        } else {
            None
        };
        let port = match port {
            Some(p) => p,
            None => {
                let r = self.cmd("PASV").await?;
                if r.code != 227 {
                    return Err(format!("The iPhone refused a data connection: {}", err(&r)));
                }
                let inside = r.text.split('(').nth(1).and_then(|s| s.split(')').next()).unwrap_or("");
                let nums: Vec<u16> = inside.split(',').filter_map(|n| n.trim().parse().ok()).collect();
                if nums.len() != 6 {
                    return Err(format!("Couldn't read the data port: {}", err(&r)));
                }
                nums[4] * 256 + nums[5]
            }
        };
        timeout(STEP, TcpStream::connect(SocketAddr::new(self.ip, port)))
            .await
            .map_err(|_| "The iPhone's data connection timed out.".to_string())?
            .map_err(|e| format!("Data connection failed: {e}"))
    }

    /// Reads a listing or a file into memory. None if it doesn't exist.
    async fn fetch(&mut self, verb: &str, path: &str) -> Result<Option<Vec<u8>>, String> {
        let mut d = self.data().await?;
        let r = self.cmd(&format!("{verb} {path}")).await?;
        if r.code >= 400 {
            return Ok(None);
        }
        let mut buf = Vec::new();
        timeout(Duration::from_secs(60), d.read_to_end(&mut buf)).await.map_err(|_| "Reading from the iPhone timed out.".to_string())?.map_err(|e| e.to_string())?;
        drop(d);
        let done = self.read().await?;
        if done.code >= 400 {
            return Err(format!("{verb} failed: {}", err(&done)));
        }
        Ok(Some(buf))
    }

    async fn store(&mut self, path: &str, mut src: impl tokio::io::AsyncRead + Unpin, mut on_bytes: impl FnMut(u64)) -> Result<(), String> {
        let mut d = self.data().await?;
        let r = self.cmd(&format!("STOR {path}")).await?;
        if r.code >= 400 {
            return Err(if r.code == 550 || r.code == 553 {
                "The iPhone refused to save the file. Turn on \"Allow write access\" on foobar2000's FTP server page.".into()
            } else {
                format!("Upload refused: {}", err(&r))
            });
        }
        let mut buf = vec![0u8; 256 * 1024];
        loop {
            if CANCEL.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let n = src.read(&mut buf).await.map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            timeout(STEP, d.write_all(&buf[..n])).await.map_err(|_| "Sending to the iPhone stalled.".to_string())?.map_err(|e| e.to_string())?;
            on_bytes(n as u64);
        }
        d.shutdown().await.map_err(|e| e.to_string())?;
        drop(d);
        let done = timeout(Duration::from_secs(60), self.read()).await.map_err(|_| "The iPhone didn't confirm the upload.".to_string())??;
        if done.code >= 400 {
            return Err(format!("Upload failed: {}", err(&done)));
        }
        Ok(())
    }

    async fn mkdir(&mut self, path: &str) -> Result<(), String> {
        // 550 usually means it's already there; a real failure shows up on the upload.
        self.cmd(&format!("MKD {path}")).await.map(|_| ())
    }

    async fn delete(&mut self, path: &str) {
        let _ = self.cmd(&format!("DELE {path}")).await;
    }

    async fn rmdir(&mut self, path: &str) {
        let _ = self.cmd(&format!("RMD {path}")).await;
    }

    /// Files (name -> size) and folder names directly inside `dir`. Names that aren't a plain
    /// single name ("..", or with slashes) are dropped, so nothing outside the folder is ever touched.
    async fn list(&mut self, dir: &str) -> Result<(HashMap<String, u64>, BTreeSet<String>), String> {
        let (files, dirs) = self.list_raw(dir).await?;
        let ok = |n: &String| !n.is_empty() && n != "." && n != ".." && !n.contains('/') && !n.contains('\\') && !n.chars().any(char::is_control);
        Ok((files.into_iter().filter(|(n, _)| ok(n)).collect(), dirs.into_iter().filter(ok).collect()))
    }

    async fn list_raw(&mut self, dir: &str) -> Result<(HashMap<String, u64>, BTreeSet<String>), String> {
        let mut files = HashMap::new();
        let mut dirs = BTreeSet::new();
        if let Some(raw) = self.fetch("MLSD", dir).await? {
            for line in String::from_utf8_lossy(&raw).lines() {
                let Some((facts, name)) = line.split_once(' ') else { continue };
                let mut kind = "";
                let mut size = 0u64;
                for f in facts.split(';') {
                    let lower = f.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("type=") {
                        kind = if v == "dir" { "dir" } else if v == "file" { "file" } else { "" };
                    } else if let Some(v) = lower.strip_prefix("size=") {
                        size = v.parse().unwrap_or(0);
                    }
                }
                match kind {
                    "file" => {
                        files.insert(name.to_string(), size);
                    }
                    "dir" => {
                        dirs.insert(name.to_string());
                    }
                    _ => {}
                }
            }
            return Ok((files, dirs));
        }
        // No MLSD: a Unix-style LIST ("-rw-r--r-- 1 user group 1234 Jan 01 12:00 name").
        if let Some(raw) = self.fetch("LIST", dir).await? {
            for line in String::from_utf8_lossy(&raw).lines() {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() < 9 {
                    continue;
                }
                // The name is everything after the 8th field (it can contain spaces).
                let mut rest = line;
                for _ in 0..8 {
                    rest = rest.trim_start();
                    rest = rest.split_once(char::is_whitespace).map(|(_, r)| r).unwrap_or("");
                }
                let name = rest.trim_start().to_string();
                if name.is_empty() || name == "." || name == ".." {
                    continue;
                }
                if line.starts_with('d') {
                    dirs.insert(name);
                } else {
                    files.insert(name, parts[4].parse().unwrap_or(0));
                }
            }
        }
        Ok((files, dirs))
    }

    async fn quit(mut self) {
        let _ = self.cmd("QUIT").await;
    }
}

/// "192.168.1.5", "192.168.1.5:2121" or "ftp://192.168.1.5:2121/".
fn parse_address(a: &str) -> Result<SocketAddr, String> {
    let s = a.trim().trim_start_matches("ftp://").trim_end_matches('/');
    let s = s.split('/').next().unwrap_or(s);
    if let Ok(sa) = s.parse::<SocketAddr>() {
        return Ok(sa);
    }
    if let Ok(ip) = s.trim_matches(['[', ']']).parse::<IpAddr>() {
        return Ok(SocketAddr::new(ip, 21));
    }
    Err("Enter the address foobar2000 shows on its FTP server page, like 192.168.1.20:2121.".into())
}

async fn open(address: &str, user: &str, pass: &str) -> Result<(Ftp, String), String> {
    let addr = parse_address(address)?;
    if !crate::devsync::engine::is_lan_ip(addr.ip()) {
        return Err("That isn't an address on your local network. Use the one foobar2000 shows on its FTP server page.".into());
    }
    let mut f = Ftp::connect(addr).await?;
    f.login(if user.trim().is_empty() { "anonymous" } else { user.trim() }, pass).await?;
    // Uploads must go inside foobar2000's music folder (its root is read-only).
    let (_, dirs) = f.list("/").await?;
    let music = dirs
        .iter()
        .find(|d| d.eq_ignore_ascii_case("foobar2000 Music Folder"))
        .or_else(|| dirs.iter().find(|d| d.to_ascii_lowercase().contains("music folder")))
        .cloned()
        .ok_or("Couldn't find \"foobar2000 Music Folder\" on the iPhone. Is this foobar2000's FTP server?")?;
    Ok((f, format!("/{music}")))
}

// ---------------------------------------------------------------------- commands

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    address: String,
    #[serde(default)]
    user: String,
    #[serde(default)]
    password: String,
}

/// Checks the address and login, and that there's a music folder to write into.
#[tauri::command]
pub async fn iphone_test(login: Login) -> Result<String, String> {
    let (f, music) = open(&login.address, &login.user, &login.password).await?;
    f.quit().await;
    Ok(music)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendFile {
    /// Path on this computer.
    local: String,
    /// Path inside the Offbeat folder on the phone ("Songs/Artist - Title.m4a").
    remote: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendText {
    remote: String,
    content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRequest {
    login: Login,
    files: Vec<SendFile>,
    texts: Vec<SendText>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    stage: &'static str,
    done: usize,
    total: usize,
    bytes: u64,
    total_bytes: u64,
    current: String,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    sent: usize,
    skipped: usize,
    removed: usize,
    playlists: usize,
    failed: Vec<String>,
    bytes: u64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Manifest {
    files: Vec<String>,
    /// Size and change time of the computer's file each song was sent from (a re-downloaded or
    /// replaced file is sent again even if it's the same size).
    stamps: HashMap<String, String>,
    /// Songs the phone wouldn't take under their real name, and the plain name used instead.
    renamed: HashMap<String, String>,
}

fn stamp(meta: &std::fs::Metadata) -> String {
    let t = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    format!("{}:{t}", meta.len())
}

/// A plain-ASCII stand-in name for a song the phone refused ("Songs/Song 3f9a1c2b.m4a").
fn plain_name(remote: &str) -> String {
    let mut h: u32 = 0x811c9dc5;
    for b in remote.bytes() {
        h = (h ^ b as u32).wrapping_mul(0x01000193);
    }
    let (dir, file) = remote.rsplit_once('/').unwrap_or(("", remote));
    let ext = file.rsplit_once('.').map(|(_, e)| e).unwrap_or("m4a");
    let name = format!("Song {h:08x}.{ext}");
    if dir.is_empty() { name } else { format!("{dir}/{name}") }
}

/// Every file under `dir` (paths relative to it), folders included, deepest folders last.
async fn walk(f: &mut Ftp, dir: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let mut files = Vec::new();
    let mut folders = Vec::new();
    let mut todo = vec![String::new()];
    while let Some(rel) = todo.pop() {
        if folders.len() > 2000 {
            break;
        }
        let path = if rel.is_empty() { dir.to_string() } else { format!("{dir}/{rel}") };
        let (names, subs) = f.list(&path).await?;
        for n in names.keys() {
            files.push(if rel.is_empty() { n.clone() } else { format!("{rel}/{n}") });
        }
        for d in subs {
            let p = if rel.is_empty() { d } else { format!("{rel}/{d}") };
            folders.push(p.clone());
            todo.push(p);
        }
    }
    Ok((files, folders))
}

fn clean_remote(p: &str) -> Option<String> {
    let parts: Vec<&str> = p.split('/').filter(|s| !s.is_empty()).collect();
    if parts.is_empty() || parts.iter().any(|s| *s == "." || *s == "..") {
        return None;
    }
    Some(parts.join("/"))
}

fn parent_dirs(p: &str) -> Vec<String> {
    let parts: Vec<&str> = p.split('/').collect();
    (1..parts.len()).map(|i| parts[..i].join("/")).collect()
}

#[tauri::command]
pub async fn iphone_cancel() {
    CANCEL.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub async fn iphone_sync(app: AppHandle, req: SyncRequest) -> Result<SyncResult, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("Already sending to the iPhone.".into());
    }
    CANCEL.store(false, Ordering::Relaxed);
    let res = run_sync(req, |p| {
        let _ = app.emit("iphone://progress", p);
    })
    .await;
    RUNNING.store(false, Ordering::SeqCst);
    res
}

async fn run_sync(req: SyncRequest, emit: impl Fn(Progress)) -> Result<SyncResult, String> {
    emit(Progress { stage: "connecting", done: 0, total: 0, bytes: 0, total_bytes: 0, current: String::new() });
    let (mut f, music) = open(&req.login.address, &req.login.user, &req.login.password).await?;
    let root = format!("{music}/{OUR_FOLDER}");
    f.mkdir(&root).await?;

    // Notes from last time: when each song's file was sent, and names the phone refused.
    let before: Manifest = f
        .fetch("RETR", &format!("{root}/{MANIFEST}"))
        .await
        .ok()
        .flatten()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut renamed = before.renamed.clone();

    // (computer path, phone path, size, stamp)
    let mut files: Vec<(String, String, u64, String)> = Vec::new();
    let mut seen = BTreeSet::new();
    for sf in &req.files {
        let Some(remote) = clean_remote(&sf.remote) else { continue };
        if !seen.insert(remote.clone()) {
            continue;
        }
        // Only audio files are ever sent (whatever the request says).
        let ext = std::path::Path::new(&sf.local).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if !crate::extra::AUDIO_EXT.contains(&ext.as_str()) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(&sf.local) else { continue };
        if meta.len() == 0 {
            continue;
        }
        files.push((sf.local.clone(), remote, meta.len(), stamp(&meta)));
    }
    let texts: Vec<(String, &str)> = req.texts.iter().filter_map(|t| clean_remote(&t.remote).map(|r| (r, t.content.as_str()))).collect();
    let on_phone = |remote: &str, renamed: &HashMap<String, String>| renamed.get(remote).cloned().unwrap_or_else(|| remote.to_string());

    // Folders, and what's already on the phone.
    emit(Progress { stage: "checking", done: 0, total: files.len(), bytes: 0, total_bytes: 0, current: String::new() });
    let mut dirs: BTreeSet<String> = BTreeSet::new();
    for p in files.iter().map(|x| x.1.as_str()).chain(texts.iter().map(|t| t.0.as_str())) {
        dirs.extend(parent_dirs(p));
    }
    for d in &dirs {
        f.mkdir(&format!("{root}/{d}")).await?;
    }
    let mut existing: HashMap<String, u64> = HashMap::new();
    let file_dirs: BTreeSet<String> = files.iter().map(|x| parent_dirs(&on_phone(&x.1, &renamed)).pop().unwrap_or_default()).collect();
    for d in &file_dirs {
        let path = if d.is_empty() { root.clone() } else { format!("{root}/{d}") };
        if let Ok((names, _)) = f.list(&path).await {
            for (n, s) in names {
                existing.insert(if d.is_empty() { n } else { format!("{d}/{n}") }, s);
            }
        }
    }

    let mut out = SyncResult::default();
    let mut stamps: HashMap<String, String> = HashMap::new();
    // Already there: same size, and the computer's file hasn't been replaced since it was sent.
    let up_to_date = |x: &(String, String, u64, String), renamed: &HashMap<String, String>| {
        let name = on_phone(&x.1, renamed);
        existing.get(&name) == Some(&x.2) && before.stamps.get(&x.1).map(|s| s == &x.3).unwrap_or(true)
    };
    let mut todo = Vec::new();
    for x in &files {
        if up_to_date(x, &renamed) {
            out.skipped += 1;
            stamps.insert(x.1.clone(), x.3.clone());
        } else {
            todo.push(x);
        }
    }
    let total_bytes: u64 = todo.iter().map(|x| x.2).sum();
    let mut sent_bytes = 0u64;
    let mut last_emit = std::time::Instant::now() - Duration::from_secs(1);
    for (i, (local, remote, _, st)) in todo.iter().enumerate() {
        if CANCEL.load(Ordering::Relaxed) {
            break;
        }
        let name = remote.rsplit('/').next().unwrap_or(remote).to_string();
        emit(Progress { stage: "sending", done: i, total: todo.len(), bytes: sent_bytes, total_bytes, current: name.clone() });
        let mut target_rel = on_phone(remote, &renamed);
        let mut attempt = 0;
        loop {
            let file = match tokio::fs::File::open(local).await {
                Ok(file) => file,
                Err(e) => {
                    out.failed.push(format!("{name}: {e}"));
                    break;
                }
            };
            let base = sent_bytes;
            let mut moved = 0u64;
            let target = format!("{root}/{target_rel}");
            let res = f
                .store(&target, file, |n| {
                    moved += n;
                    if last_emit.elapsed() > Duration::from_millis(250) {
                        last_emit = std::time::Instant::now();
                        emit(Progress { stage: "sending", done: i, total: todo.len(), bytes: base + moved, total_bytes, current: name.clone() });
                    }
                })
                .await;
            match res {
                Ok(()) => {
                    sent_bytes += moved;
                    out.sent += 1;
                    stamps.insert(remote.clone(), st.clone());
                    break;
                }
                Err(e) if e == "cancelled" => {
                    // Don't leave half a song behind.
                    f.delete(&target).await;
                    break;
                }
                Err(e) => {
                    // A lost connection ends the whole sync.
                    if e.contains("closed the connection") || e.contains("stopped answering") {
                        return Err(e);
                    }
                    // The phone wouldn't take this name: try once more under a plain one (the
                    // song's own tags still carry its real title, which foobar2000 shows).
                    if attempt == 0 && !target_rel.is_ascii() {
                        attempt += 1;
                        target_rel = plain_name(remote);
                        renamed.insert(remote.clone(), target_rel.clone());
                        continue;
                    }
                    out.failed.push(format!("{name}: {e}"));
                    break;
                }
            }
        }
    }
    out.bytes = sent_bytes;
    let cancelled = CANCEL.load(Ordering::Relaxed);

    // Playlists point at the names the songs really have on the phone.
    let mut wanted: BTreeSet<String> = files.iter().map(|x| on_phone(&x.1, &renamed)).collect();
    if !cancelled {
        emit(Progress { stage: "playlists", done: todo.len(), total: todo.len(), bytes: sent_bytes, total_bytes, current: String::new() });
        for (remote, content) in &texts {
            let mut body = content.to_string();
            for (orig, plain) in &renamed {
                if let (Some(o), Some(p)) = (orig.rsplit('/').next(), plain.rsplit('/').next()) {
                    body = body.replace(&format!("Songs/{o}"), &format!("Songs/{p}"));
                }
            }
            match f.store(&format!("{root}/{remote}"), std::io::Cursor::new(body.into_bytes()), |_| {}).await {
                Ok(()) => out.playlists += 1,
                Err(e) => out.failed.push(format!("{remote}: {e}")),
            }
        }
        wanted.extend(texts.iter().map(|t| t.0.clone()));

        // Clean-up: the Offbeat folder on the phone is Offbeat's, so anything in it that isn't part
        // of this sync goes (songs that left every sent playlist, renamed or unticked playlists,
        // and copies saved under broken names by earlier versions).
        emit(Progress { stage: "cleaning", done: todo.len(), total: todo.len(), bytes: sent_bytes, total_bytes, current: String::new() });
        if let Ok((all, folders)) = walk(&mut f, &root).await {
            for p in all {
                if p != MANIFEST && !wanted.contains(&p) {
                    f.delete(&format!("{root}/{p}")).await;
                    out.removed += 1;
                }
            }
            // Empty folders (deepest first; one with anything in it won't delete).
            let mut gone: Vec<String> = folders.into_iter().filter(|d| !dirs.contains(d)).collect();
            gone.sort_by_key(|d| std::cmp::Reverse(d.matches('/').count()));
            for d in gone {
                f.rmdir(&format!("{root}/{d}")).await;
            }
        }
    }

    // Keep stamps for songs not re-checked this time (a cancelled sync) so they aren't resent.
    for (k, v) in &before.stamps {
        if !stamps.contains_key(k) && files.iter().any(|x| &x.1 == k) {
            stamps.insert(k.clone(), v.clone());
        }
    }
    renamed.retain(|k, _| files.iter().any(|x| &x.1 == k));
    let manifest = Manifest { files: wanted.into_iter().collect(), stamps, renamed };
    let _ = f.store(&format!("{root}/{MANIFEST}"), std::io::Cursor::new(serde_json::to_vec(&manifest).unwrap_or_default()), |_| {}).await;
    f.quit().await;
    emit(Progress { stage: "done", done: todo.len(), total: todo.len(), bytes: sent_bytes, total_bytes, current: String::new() });
    if cancelled {
        return Err("cancelled".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn req(files: Vec<(&str, &str)>, texts: Vec<(&str, &str)>) -> SyncRequest {
        SyncRequest {
            login: Login { address: "127.0.0.1:2121".into(), user: String::new(), password: String::new() },
            files: files.into_iter().map(|(l, r)| SendFile { local: l.into(), remote: r.into() }).collect(),
            texts: texts.into_iter().map(|(r, c)| SendText { remote: r.into(), content: c.into() }).collect(),
        }
    }

    /// Needs an FTP server on 127.0.0.1:2121 with a writable "foobar2000 Music Folder" (anonymous
    /// login), e.g. pyftpdlib. Run with: cargo test --lib iphone -- --ignored
    #[test]
    #[ignore]
    fn sync_against_local_server() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            std::fs::write("/tmp/a song.m4a", vec![7u8; 600_000]).unwrap();
            std::fs::write("/tmp/b.mp3", vec![9u8; 1234]).unwrap();
            let cjk = "Songs/傲七爷 - 是想你的声音啊 - DJ版.m4a";
            let both = vec![("/tmp/a song.m4a", "Songs/A - One.m4a"), ("/tmp/b.mp3", cjk)];
            let r = run_sync(req(both.clone(), vec![("Playlists/Folder/Sub/Mix.m3u8", "#EXTM3U\n../../../Songs/A - One.m4a\n")]), |_| {}).await.unwrap();
            assert_eq!((r.sent, r.skipped, r.playlists, r.removed), (2, 0, 1, 0), "{:?}", r.failed);
            assert!(std::path::Path::new("/tmp/ftproot/foobar2000 Music Folder/Offbeat").join(cjk).exists(), "CJK name kept");
            // A broken copy from an older version gets cleaned up; nothing else is resent.
            std::fs::write("/tmp/ftproot/foobar2000 Music Folder/Offbeat/Songs/;  , .m4a", b"x").unwrap();
            let r = run_sync(req(both.clone(), vec![("Playlists/Folder/Sub/Mix.m3u8", "x")]), |_| {}).await.unwrap();
            assert_eq!((r.sent, r.skipped, r.removed), (0, 2, 1), "{:?}", r.failed);
            // The computer's file is replaced (same size): sent again.
            std::thread::sleep(std::time::Duration::from_millis(1100));
            std::fs::write("/tmp/b.mp3", vec![8u8; 1234]).unwrap();
            let r = run_sync(req(both, vec![("Playlists/Folder/Sub/Mix.m3u8", "x")]), |_| {}).await.unwrap();
            assert_eq!((r.sent, r.skipped), (1, 1));
            // B leaves, the playlist moves: old files and empty folders are cleaned up.
            let r = run_sync(req(vec![("/tmp/a song.m4a", "Songs/A - One.m4a")], vec![("Playlists/Mix.m3u8", "y")]), |_| {}).await.unwrap();
            assert_eq!((r.sent, r.skipped, r.removed), (0, 1, 2), "{:?}", r.failed);
        });
    }
}
