//! Generic HTTP GET (for lyrics and artist-info sources, avoiding browser CORS limits)
//! and a small on-disk cache in the app data folder.

use serde::Serialize;
use std::time::Duration;
use tauri::AppHandle;

#[derive(Serialize)]
pub struct HttpResponse {
    status: u16,
    body: String,
}

#[tauri::command]
pub async fn http_get(url: String) -> Result<HttpResponse, String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only http(s) URLs are allowed".into());
    }
    let resp = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?
        .get(&url)
        // LRCLIB asks clients to identify themselves.
        .header("User-Agent", "Offbeat/0.1 (personal music player)")
        .send()
        .await
        .map_err(|e| format!("Request failed: {e}"))?;
    let status = resp.status().as_u16();
    let body = resp.text().await.map_err(|e| e.to_string())?;
    Ok(HttpResponse { status, body })
}

fn cache_path(app: &AppHandle, kind: &str, key: &str) -> Result<std::path::PathBuf, String> {
    let ok = |s: &str| !s.is_empty() && s.len() <= 120 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !ok(kind) || !ok(key) {
        return Err("Invalid cache key".into());
    }
    let dir = crate::storage::data_dir(app)?.join("cache").join(kind);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{key}.json")))
}

#[tauri::command]
pub fn cache_read(app: AppHandle, kind: String, key: String) -> Result<Option<String>, String> {
    let p = cache_path(&app, &kind, &key)?;
    if !p.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&p).map_err(|e| e.to_string())?;
    // Reading counts as using it: automatic cleanup removes entries by last use.
    if let Ok(f) = std::fs::File::options().write(true).open(&p) {
        let _ = f.set_modified(std::time::SystemTime::now());
    }
    Ok(Some(text))
}

/// Every entry of one cache folder as (key, content), for searching through lyrics. Doesn't count as
/// using them.
#[tauri::command(async)]
pub fn cache_read_all(app: AppHandle, kind: String) -> Result<Vec<(String, String)>, String> {
    if kind.is_empty() || !kind.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid cache kind".into());
    }
    let dir = crate::storage::data_dir(&app)?.join("cache").join(&kind);
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(Vec::new()) };
    Ok(entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter_map(|p| Some((p.file_stem()?.to_str()?.to_string(), std::fs::read_to_string(&p).ok()?)))
        .collect())
}

#[derive(Serialize)]
pub struct CacheInfo {
    kind: String,
    files: u64,
    bytes: u64,
}

/// Size of each cache folder, for the storage panel in Settings.
#[tauri::command]
pub fn cache_stats(app: AppHandle) -> Result<Vec<CacheInfo>, String> {
    let root = crate::storage::data_dir(&app)?.join("cache");
    let mut out = Vec::new();
    let Ok(dirs) = std::fs::read_dir(&root) else { return Ok(out) };
    for d in dirs.flatten() {
        if !d.path().is_dir() {
            continue;
        }
        let (mut files, mut bytes) = (0u64, 0u64);
        if let Ok(entries) = std::fs::read_dir(d.path()) {
            for e in entries.flatten() {
                if let Ok(m) = e.metadata() {
                    if m.is_file() {
                        files += 1;
                        bytes += m.len();
                    }
                }
            }
        }
        out.push(CacheInfo { kind: d.file_name().to_string_lossy().into_owned(), files, bytes });
    }
    Ok(out)
}

/// Deletes cache entries of `kind` that haven't been used for `days` days. Returns how many were removed.
#[tauri::command]
pub fn cache_prune(app: AppHandle, kind: String, days: u64) -> Result<u64, String> {
    if kind.is_empty() || !kind.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Invalid cache kind".into());
    }
    let dir = crate::storage::data_dir(&app)?.join("cache").join(&kind);
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(0) };
    let cutoff = std::time::SystemTime::now() - std::time::Duration::from_secs(days.max(1) * 86400);
    let mut removed = 0;
    for e in entries.flatten() {
        let Ok(m) = e.metadata() else { continue };
        if m.is_file() && m.modified().map(|t| t < cutoff).unwrap_or(false) && std::fs::remove_file(e.path()).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn cache_write(app: AppHandle, kind: String, key: String, content: String) -> Result<(), String> {
    std::fs::write(cache_path(&app, &kind, &key)?, content).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cache_clear(app: AppHandle, kind: String) -> Result<(), String> {
    let dir = crate::storage::data_dir(&app)?.join("cache").join(&kind);
    if dir.exists() && kind.chars().all(|c| c.is_ascii_alphanumeric()) {
        std::fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Writes a text file (e.g. song.lrc) next to a downloaded song, inside the music folder only.
#[tauri::command]
pub fn write_sidecar(audio_path: String, extension: String, content: String, music_dir: String) -> Result<String, String> {
    if !matches!(extension.as_str(), "lrc" | "txt") {
        return Err("Unsupported sidecar type".into());
    }
    let audio = std::path::Path::new(&audio_path).canonicalize().map_err(|e| e.to_string())?;
    let dir = std::path::Path::new(&music_dir).canonicalize().map_err(|e| e.to_string())?;
    if !audio.starts_with(&dir) {
        return Err("Song is outside the music folder".into());
    }
    let target = audio.with_extension(&extension);
    std::fs::write(&target, content).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}
