//! Device sync: playlists, folders, banners and listening stats shared between your own
//! devices, plus sending songs over the local network. See engine.rs for how data use is kept
//! low and who is allowed to connect.

pub mod blobs;
pub mod engine;
pub mod files;
pub mod metered;
pub mod pair;
pub mod proto;
pub mod store;

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Manager, State};

pub use engine::Engine;

pub struct Sync(pub Arc<Engine>);

/// Called from the app's setup.
pub fn init(app: &AppHandle) -> Result<(), String> {
    let eng = Engine::load(app.clone())?;
    eng.start();
    app.manage(Sync(eng));
    Ok(())
}

pub fn shutdown(app: &AppHandle) {
    if let Some(s) = app.try_state::<Sync>() {
        s.0.shutdown();
    }
}

type R<T> = Result<T, String>;

#[tauri::command]
pub fn devsync_status(s: State<'_, Sync>) -> engine::Status {
    s.0.status()
}

#[tauri::command]
pub fn devsync_set_config(s: State<'_, Sync>, patch: Value) -> R<()> {
    s.0.set_config(patch)?;
    s.0.kick();
    Ok(())
}

/// The app's current library (as sync records) and playlists kept off sync on this device.
#[tauri::command]
pub async fn devsync_projection(s: State<'_, Sync>, records: BTreeMap<String, BTreeMap<String, Value>>, skip: Vec<String>) -> R<usize> {
    let eng = s.0.clone();
    // Pictures may need shrinking; keep that off the main thread.
    tauri::async_runtime::spawn_blocking(move || eng.apply_projection(records, skip)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn devsync_library(s: State<'_, Sync>) -> BTreeMap<String, BTreeMap<String, Value>> {
    s.0.library_view(None)
}

#[tauri::command]
pub fn devsync_record_play(s: State<'_, Sync>, track: String, ms: u64, day: String, hour: u8, meta: Option<Value>) {
    s.0.record_play(track, ms, day, hour, meta);
}

#[tauri::command]
pub fn devsync_set_baseline(s: State<'_, Sync>, years: BTreeMap<String, Value>) -> R<()> {
    s.0.set_baseline(years)
}

#[tauri::command]
pub fn devsync_remote_stats(s: State<'_, Sync>) -> Value {
    s.0.remote_stats()
}

#[tauri::command]
pub async fn devsync_open_pairing(s: State<'_, Sync>) -> R<String> {
    s.0.clone().open_pairing().await
}

#[tauri::command]
pub async fn devsync_close_pairing(s: State<'_, Sync>) -> R<()> {
    s.0.clone().close_pairing().await;
    Ok(())
}

#[tauri::command]
pub fn devsync_scanning(s: State<'_, Sync>, on: bool) {
    s.0.scanning(on);
}

#[tauri::command]
pub async fn devsync_nearby(s: State<'_, Sync>) -> R<Vec<engine::NearbyDevice>> {
    Ok(s.0.clone().nearby().await)
}

#[tauri::command]
pub fn devsync_request_pair(s: State<'_, Sync>, target: String) -> R<String> {
    s.0.request_pair(target)
}

#[tauri::command]
pub fn devsync_answer_pair(s: State<'_, Sync>, request: u64, code: Option<String>) -> R<()> {
    s.0.answer_pair(request, code)
}

#[tauri::command]
pub async fn devsync_remove_device(s: State<'_, Sync>, id: String, hide_history: bool) -> R<()> {
    s.0.clone().remove_device(&id, hide_history).await
}

#[tauri::command]
pub async fn devsync_leave(s: State<'_, Sync>) -> R<()> {
    s.0.clone().leave().await
}

#[tauri::command]
pub fn devsync_sync_now(s: State<'_, Sync>) {
    s.0.sync_now();
}

#[tauri::command]
pub fn devsync_send_songs(s: State<'_, Sync>, device: String, songs: Vec<files::SendSong>) -> R<u64> {
    files::start_send(s.0.clone(), device, songs)
}

#[tauri::command]
pub fn devsync_cancel_transfer(s: State<'_, Sync>, transfer: u64) {
    s.0.files.cancel(transfer);
}

#[tauri::command]
pub fn devsync_answer_offer(s: State<'_, Sync>, offer: u64, ids: Option<Vec<String>>, videos: Option<Vec<String>>, music_dir: Option<String>) -> R<()> {
    files::answer(&s.0, offer, ids, videos.unwrap_or_default(), music_dir)
}

/// Members currently seen on the local network (where songs can be sent).
#[tauri::command]
pub fn devsync_nearby_members(s: State<'_, Sync>) -> Vec<String> {
    let st = s.0.status();
    st.members.into_iter().filter(|m| !m.me && m.nearby).map(|m| m.id).collect()
}

/// Deletes synced pictures nothing uses (the app passes the pictures its library uses).
#[tauri::command]
pub fn devsync_prune_pictures(s: State<'_, Sync>, used: Vec<String>) -> usize {
    let mut keep: HashSet<String> = HashSet::new();
    for u in used {
        let p = std::path::Path::new(u.strip_prefix("local:").unwrap_or(&u));
        if let Some(stem) = p.file_stem().and_then(|x| x.to_str()) {
            keep.insert(stem.to_string());
        }
    }
    // Pictures the synced data still refers to stay too.
    for (_, fields) in s.0.library_view(None) {
        for v in fields.values() {
            if let Some(h) = v.as_str().and_then(|x| x.strip_prefix("blob:")) {
                keep.insert(h.to_string());
            }
            if let Some(p) = v.as_str().and_then(|x| x.strip_prefix("local:")) {
                if let Some(stem) = std::path::Path::new(p).file_stem().and_then(|x| x.to_str()) {
                    keep.insert(stem.to_string());
                }
            }
        }
    }
    s.0.blobs.prune(&keep)
}
