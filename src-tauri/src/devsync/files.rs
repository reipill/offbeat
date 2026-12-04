//! Sending downloaded songs to another paired device. Local network only: the connection must
//! go directly between the two devices on the same network (no relay, no internet), checked
//! before and during the transfer. The receiver sees what's coming, skips songs it already
//! has, and has to accept before anything is written.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use iroh::endpoint::Connection;
use iroh::PublicKey;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::Emitter;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

use super::engine::{conn_is_lan, Engine, ALPN_FILES};
use super::proto::{recv, recv_msg, send, send_chunk, Frame, Msg, OfferSong, CHUNK, KIND_CHUNK, KIND_MSG};

const AUDIO_EXT: &[&str] = &["m4a", "mp3", "opus", "ogg", "flac", "wav", "aac", "webm", "mp4"];
const MAX_SONGS: usize = 5000;
const MAX_FILE: u64 = 2 * 1024 * 1024 * 1024;
const ANSWER_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Default)]
pub struct Transfers {
    active: AtomicUsize,
    next: AtomicU64,
    offers: Mutex<HashMap<u64, oneshot::Sender<Option<(Vec<String>, PathBuf)>>>>,
    cancelled: Mutex<HashSet<u64>>,
}

impl Transfers {
    pub fn busy(&self) -> bool {
        self.active.load(Ordering::Relaxed) > 0
    }
    fn id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed) + 1
    }
    pub fn cancel(&self, id: u64) {
        self.cancelled.lock().unwrap().insert(id);
    }
    fn is_cancelled(&self, id: u64) -> bool {
        self.cancelled.lock().unwrap().contains(&id)
    }
}

/// Keeps the "transfer running" count right even on early returns.
struct Busy<'a>(&'a Transfers);
impl<'a> Busy<'a> {
    fn new(t: &'a Transfers) -> Self {
        t.active.fetch_add(1, Ordering::Relaxed);
        Busy(t)
    }
}
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.active.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendSong {
    pub id: String,
    pub path: String,
    /// File name to suggest (without extension), e.g. "Artist - Title".
    pub name: String,
    pub title: String,
    pub artists: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    transfer: u64,
    direction: &'static str,
    device: String,
    done_songs: usize,
    total_songs: usize,
    done_bytes: u64,
    total_bytes: u64,
    current: Option<String>,
    state: &'static str,
    error: Option<String>,
}

fn emit(eng: &Engine, p: &Progress) {
    let _ = eng.app.emit("devsync://transfer", p.clone());
}

fn ext_of(path: &Path) -> Option<String> {
    let e = path.extension()?.to_str()?.to_lowercase();
    AUDIO_EXT.contains(&e.as_str()).then_some(e)
}

/// A safe file name: no folders, no reserved characters, reasonable length.
pub fn safe_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    let mut out: String = trimmed.chars().take(120).collect();
    if out.is_empty() {
        out = "Song".into();
    }
    // Windows reserved names.
    let upper = out.to_uppercase();
    let stem = upper.split('.').next().unwrap_or("");
    if ["CON", "PRN", "AUX", "NUL"].contains(&stem) || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4) {
        out = format!("_{out}");
    }
    out
}

fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    p
}

async fn wait_for_lan(conn: &Connection) -> bool {
    let until = Instant::now() + Duration::from_secs(6);
    while Instant::now() < until {
        if conn_is_lan(conn) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    false
}

const NOT_LAN: &str = "The devices aren't connected directly over the same network, so nothing was sent. Sending songs only works on the same Wi-Fi or wired network.";

// ---------------------------------------------------------------------- sending

pub fn start_send(eng: Arc<Engine>, device: String, songs: Vec<SendSong>) -> Result<u64, String> {
    if !eng.state.lock().unwrap().is_member(&device) {
        return Err("That device isn't in your group.".into());
    }
    if songs.is_empty() {
        return Err("No downloaded songs to send.".into());
    }
    let id = eng.files.id();
    tauri::async_runtime::spawn(async move {
        let _busy = Busy::new(&eng.files);
        eng.kick();
        let res = send_task(&eng, id, &device, songs).await;
        if let Err(e) = res {
            emit(&eng, &Progress { transfer: id, direction: "out", device, done_songs: 0, total_songs: 0, done_bytes: 0, total_bytes: 0, current: None, state: "failed", error: Some(e) });
        }
    });
    Ok(id)
}

async fn send_task(eng: &Arc<Engine>, id: u64, device: &str, songs: Vec<SendSong>) -> Result<(), String> {
    // Files and their sizes, checked on this side.
    let mut files: HashMap<String, (PathBuf, u64)> = HashMap::new();
    let mut offer = Vec::new();
    for s in songs.into_iter().take(MAX_SONGS) {
        let path = PathBuf::from(&s.path);
        let (Some(ext), Ok(meta)) = (ext_of(&path), std::fs::metadata(&path)) else { continue };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FILE || files.contains_key(&s.id) {
            continue;
        }
        files.insert(s.id.clone(), (path, meta.len()));
        offer.push((OfferSong { id: s.id, title: s.title, artists: s.artists, duration_ms: s.duration_ms, size: meta.len(), ext }, s.name));
    }
    if offer.is_empty() {
        return Err("None of those songs are downloaded on this device.".into());
    }
    let total_bytes: u64 = offer.iter().map(|(o, _)| o.size).sum();

    let mut ep = None;
    for _ in 0..100 {
        ep = eng.endpoint().await;
        if ep.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let ep = ep.ok_or("Sync is off on this device.")?;
    let pk: PublicKey = device.parse().map_err(|_| "bad device")?;
    let conn = tokio::time::timeout(Duration::from_secs(20), ep.connect(pk, ALPN_FILES))
        .await
        .map_err(|_| "Couldn't reach that device. Is Offbeat open on it?".to_string())?
        .map_err(|_| "Couldn't reach that device. Is Offbeat open on it?".to_string())?;
    let res = async {
        if !wait_for_lan(&conn).await {
            return Err(NOT_LAN.to_string());
        }
        let (mut w, mut r) = conn.open_bi().await.map_err(|e| e.to_string())?;
        let names: HashMap<String, String> = offer.iter().map(|(o, n)| (o.id.clone(), n.clone())).collect();
        let songs: Vec<OfferSong> = offer.iter().map(|(o, _)| o.clone()).collect();
        let mut p = Progress { transfer: id, direction: "out", device: device.to_string(), done_songs: 0, total_songs: songs.len(), done_bytes: 0, total_bytes, current: None, state: "waiting", error: None };
        emit(eng, &p);
        send(&mut w, &Msg::Offer { songs: songs.clone(), total_bytes }).await.map_err(|e| e.to_string())?;
        let accepted = match tokio::time::timeout(ANSWER_TIMEOUT + Duration::from_secs(10), recv_msg(&mut r)).await {
            Ok(Ok((Msg::Accept { ids }, _))) => ids,
            Ok(Ok((Msg::Decline { reason }, _))) => return Err(reason.chars().take(200).collect()),
            _ => return Err("The other device didn't answer.".into()),
        };
        let accepted: Vec<String> = songs.iter().map(|s| s.id.clone()).filter(|i| accepted.contains(i)).collect();
        p.total_songs = accepted.len();
        p.total_bytes = accepted.iter().filter_map(|i| files.get(i)).map(|f| f.1).sum();
        p.state = "sending";
        emit(eng, &p);
        let mut last_emit = Instant::now();
        let mut buf = vec![0u8; CHUNK];
        for sid in accepted {
            if eng.files.is_cancelled(id) {
                return Err("Cancelled.".into());
            }
            // Re-checked for every song: if the connection moved off the local network, stop.
            if !conn_is_lan(&conn) {
                return Err(NOT_LAN.to_string());
            }
            let (path, size) = files[&sid].clone();
            let title = songs.iter().find(|s| s.id == sid).map(|s| s.title.clone());
            p.current = title;
            send(&mut w, &Msg::FileStart { id: sid.clone(), name: names[&sid].clone(), size }).await.map_err(|e| e.to_string())?;
            let mut f = tokio::fs::File::open(&path).await.map_err(|e| format!("Couldn't open a song: {e}"))?;
            let mut hasher = Sha256::new();
            let mut sent = 0u64;
            loop {
                let n = f.read(&mut buf).await.map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                if sent + n as u64 > size {
                    return Err("A song changed while sending.".into());
                }
                hasher.update(&buf[..n]);
                send_chunk(&mut w, &buf[..n]).await.map_err(|e| e.to_string())?;
                sent += n as u64;
                p.done_bytes += n as u64;
                if last_emit.elapsed() > Duration::from_millis(250) {
                    last_emit = Instant::now();
                    emit(eng, &p);
                }
            }
            send(&mut w, &Msg::FileEnd { id: sid.clone(), sha256: hex::encode(hasher.finalize()) }).await.map_err(|e| e.to_string())?;
            match tokio::time::timeout(Duration::from_secs(60), recv_msg(&mut r)).await {
                Ok(Ok((Msg::FileSaved { ok: true, .. }, _))) => {}
                Ok(Ok((Msg::FileSaved { ok: false, .. }, _))) => return Err("The other device couldn't save a song.".into()),
                _ => return Err("The other device stopped answering.".into()),
            }
            p.done_songs += 1;
            emit(eng, &p);
        }
        send(&mut w, &Msg::TransferDone).await.map_err(|e| e.to_string())?;
        let _ = w.finish();
        let _ = tokio::time::timeout(Duration::from_secs(5), conn.closed()).await;
        p.state = "done";
        p.current = None;
        emit(eng, &p);
        Ok(())
    }
    .await;
    eng.count_usage(&conn);
    conn.close(0u32.into(), b"bye");
    res
}

// ---------------------------------------------------------------------- receiving

/// The person's answer: which songs to receive (the app already left out ones it has) and
/// the music folder to put them in. None = declined.
pub fn answer(eng: &Engine, offer: u64, ids: Option<Vec<String>>, music_dir: Option<String>) -> Result<(), String> {
    let tx = eng.files.offers.lock().unwrap().remove(&offer).ok_or("That offer has expired.")?;
    let answer = match (ids, music_dir) {
        (Some(ids), Some(dir)) => {
            let dir = PathBuf::from(dir);
            if !dir.is_dir() {
                return Err("Pick a music folder in Settings first.".into());
            }
            Some((ids, dir))
        }
        _ => None,
    };
    let _ = tx.send(answer);
    Ok(())
}

pub async fn serve(eng: Arc<Engine>, conn: Connection) {
    let _busy = Busy::new(&eng.files);
    let device = conn.remote_id().to_string();
    let res = receive(&eng, &conn, &device).await;
    if let Err((transfer, e)) = res {
        emit(&eng, &Progress { transfer, direction: "in", device, done_songs: 0, total_songs: 0, done_bytes: 0, total_bytes: 0, current: None, state: "failed", error: Some(e) });
    }
    eng.count_usage(&conn);
    conn.close(0u32.into(), b"bye");
}

async fn receive(eng: &Arc<Engine>, conn: &Connection, device: &str) -> Result<(), (u64, String)> {
    let id = eng.files.id();
    let fail = |e: String| (id, e);
    let (mut w, mut r) = conn.accept_bi().await.map_err(|e| fail(e.to_string()))?;
    let (songs, total_bytes) = match tokio::time::timeout(Duration::from_secs(20), recv_msg(&mut r)).await {
        Ok(Ok((Msg::Offer { songs, total_bytes }, _))) => (songs, total_bytes),
        _ => return Err(fail("bad offer".into())),
    };
    // Check the offer before showing it.
    let valid = songs.len() <= MAX_SONGS
        && songs.iter().all(|s| {
            !s.id.is_empty() && s.id.len() <= 200 && s.title.len() <= 500 && s.artists.len() <= 50 && s.size <= MAX_FILE && AUDIO_EXT.contains(&s.ext.as_str())
        });
    if !valid {
        let _ = send(&mut w, &Msg::Decline { reason: "That list of songs couldn't be read.".into() }).await;
        return Err(fail("bad offer".into()));
    }
    if !wait_for_lan(conn).await {
        let _ = send(&mut w, &Msg::Decline { reason: NOT_LAN.into() }).await;
        return Err(fail(NOT_LAN.into()));
    }
    let name = eng
        .state
        .lock()
        .unwrap()
        .get(&format!("mb:{device}"), "name")
        .and_then(|v| v.as_str())
        .unwrap_or("Another device")
        .to_string();
    let (tx, rx) = oneshot::channel();
    eng.files.offers.lock().unwrap().insert(id, tx);
    let _ = eng.app.emit("devsync://offer", json!({ "offer": id, "from": name, "device": device, "songs": songs, "totalBytes": total_bytes }));
    let answer = tokio::time::timeout(ANSWER_TIMEOUT, rx).await.ok().and_then(|r| r.ok()).flatten();
    eng.files.offers.lock().unwrap().remove(&id);
    let Some((ids, music_dir)) = answer else {
        let _ = send(&mut w, &Msg::Decline { reason: format!("{} didn't accept the songs.", eng.config.lock().unwrap().device_name) }).await;
        let _ = eng.app.emit("devsync://offer-closed", id);
        return Ok(());
    };
    let wanted: HashSet<String> = ids.into_iter().filter(|i| songs.iter().any(|s| &s.id == i)).collect();
    send(&mut w, &Msg::Accept { ids: songs.iter().filter(|s| wanted.contains(&s.id)).map(|s| s.id.clone()).collect() })
        .await
        .map_err(|e| fail(e.to_string()))?;
    if wanted.is_empty() {
        return Ok(());
    }
    let by_id: HashMap<&str, &OfferSong> = songs.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut p = Progress {
        transfer: id,
        direction: "in",
        device: name,
        done_songs: 0,
        total_songs: wanted.len(),
        done_bytes: 0,
        total_bytes: songs.iter().filter(|s| wanted.contains(&s.id)).map(|s| s.size).sum(),
        current: None,
        state: "receiving",
        error: None,
    };
    emit(eng, &p);
    let mut received: HashSet<String> = HashSet::new();
    let mut last_emit = Instant::now();
    loop {
        if !conn_is_lan(conn) {
            return Err(fail(NOT_LAN.into()));
        }
        let msg = match tokio::time::timeout(Duration::from_secs(60), recv_msg(&mut r)).await {
            Ok(Ok((m, _))) => m,
            _ => return Err(fail("The other device stopped sending.".into())),
        };
        let (sid, fname, size) = match msg {
            Msg::FileStart { id: sid, name, size } => (sid, name, size),
            Msg::TransferDone => break,
            _ => return Err(fail("unexpected message".into())),
        };
        let Some(song) = by_id.get(sid.as_str()).filter(|_| wanted.contains(&sid) && !received.contains(&sid)) else {
            return Err(fail("a song that wasn't accepted".into()));
        };
        if size != song.size {
            return Err(fail("song size changed".into()));
        }
        p.current = Some(song.title.clone());
        let tmp = music_dir.join(format!(".offbeat-{}.part", rand::random::<u64>()));
        let result = async {
            let mut f = tokio::fs::File::create(&tmp).await.map_err(|e| format!("Couldn't save a song: {e}"))?;
            let mut hasher = Sha256::new();
            let mut got = 0u64;
            let sum = loop {
                match tokio::time::timeout(Duration::from_secs(60), recv(&mut r, &[KIND_CHUNK, KIND_MSG])).await {
                    Ok(Ok((Frame::Chunk(data), _))) => {
                        got += data.len() as u64;
                        if got > size {
                            return Err("song larger than announced".to_string());
                        }
                        hasher.update(&data);
                        f.write_all(&data).await.map_err(|e| format!("Couldn't save a song: {e}"))?;
                        p.done_bytes += data.len() as u64;
                        if last_emit.elapsed() > Duration::from_millis(250) {
                            last_emit = Instant::now();
                            emit(eng, &p);
                        }
                    }
                    Ok(Ok((Frame::Msg(Msg::FileEnd { id: end_id, sha256 }), _))) if end_id == sid => break sha256,
                    _ => return Err("the transfer broke off".to_string()),
                }
            };
            f.flush().await.map_err(|e| e.to_string())?;
            drop(f);
            if got != size || hex::encode(hasher.finalize()) != sum {
                return Err("a song arrived damaged".to_string());
            }
            let target = unique_path(&music_dir, &safe_name(&fname), &song.ext);
            tokio::fs::rename(&tmp, &target).await.map_err(|e| e.to_string())?;
            Ok(target)
        }
        .await;
        match result {
            Ok(target) => {
                received.insert(sid.clone());
                p.done_songs += 1;
                let path = target.to_string_lossy().into_owned();
                send(&mut w, &Msg::FileSaved { id: sid.clone(), ok: true, path: None }).await.map_err(|e| fail(e.to_string()))?;
                let _ = eng.app.emit("devsync://file-received", json!({ "offer": id, "id": sid, "path": path, "song": song }));
                emit(eng, &p);
            }
            Err(e) => {
                let _ = tokio::fs::remove_file(&tmp).await;
                let _ = send(&mut w, &Msg::FileSaved { id: sid, ok: false, path: None }).await;
                return Err(fail(e));
            }
        }
    }
    p.state = "done";
    p.current = None;
    emit(eng, &p);
    let _ = w.finish();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_safe() {
        assert_eq!(safe_name("../../evil"), "_.._evil");
        assert_eq!(safe_name("AC/DC - Back In Black"), "AC_DC - Back In Black");
        assert_eq!(safe_name("CON"), "_CON");
        assert_eq!(safe_name("  ...  "), "Song");
        assert!(!safe_name("a\\b:c*d?e\"f<g>h|i").contains(['\\', ':', '*', '?', '"', '<', '>', '|']));
    }
}
