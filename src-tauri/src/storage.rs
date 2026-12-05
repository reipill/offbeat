//! App data lives in the OS app-data folder:
//!   Windows: %AppData%\com.offbeat.player
//!   macOS:   ~/Library/Application Support/com.offbeat.player
//!   Linux:   ~/.local/share/com.offbeat.player
//! Music files live in a folder the user picks (stored in settings), not here.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create data folder: {e}"))?;
    Ok(dir)
}

fn json_path(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(format!("Invalid data file name: {name}"));
    }
    Ok(data_dir(app)?.join(format!("{name}.json")))
}

pub fn read_json_file(app: &AppHandle, name: &str) -> Result<Option<String>, String> {
    let path = json_path(app, name)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| e.to_string())
}

pub fn write_json_file(app: &AppHandle, name: &str, content: &str) -> Result<(), String> {
    let path = json_path(app, name)?;
    // Write to a temp file then rename, so a crash mid-write can't corrupt the library.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

pub fn remove_json_file(app: &AppHandle, name: &str) -> Result<(), String> {
    let path = json_path(app, name)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    data_dir: String,
    bin_dir: String,
    suggested_music_dir: String,
    os: String,
}

#[tauri::command]
pub fn app_paths(app: AppHandle) -> Result<AppPaths, String> {
    let data = data_dir(&app)?;
    let suggested = app
        .path()
        .audio_dir()
        .map(|d| d.join("Offbeat"))
        .unwrap_or_else(|_| data.join("Music"));
    Ok(AppPaths {
        data_dir: data.to_string_lossy().into_owned(),
        bin_dir: crate::tools::bin_dir(&app)?.to_string_lossy().into_owned(),
        suggested_music_dir: suggested.to_string_lossy().into_owned(),
        os: std::env::consts::OS.to_string(),
    })
}

#[tauri::command]
pub fn load_json(app: AppHandle, name: String) -> Result<Option<String>, String> {
    read_json_file(&app, &name)
}

#[tauri::command]
pub fn save_json(app: AppHandle, name: String, content: String) -> Result<(), String> {
    write_json_file(&app, &name, &content)
}

/// Deletes a downloaded track, but only if it sits inside the music folder.
#[tauri::command]
pub fn delete_track_file(path: String, music_dir: String) -> Result<bool, String> {
    let file = Path::new(&path);
    if !file.exists() {
        return Ok(false);
    }
    let file = file.canonicalize().map_err(|e| e.to_string())?;
    let dir = Path::new(&music_dir).canonicalize().map_err(|e| e.to_string())?;
    if !file.starts_with(&dir) || !file.is_file() {
        return Err("Refusing to delete a file outside the music folder".into());
    }
    std::fs::remove_file(&file).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn files_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| Path::new(p).is_file()).collect()
}

/// Data files the app writes on its own (not the library or settings) that the user can clear.
const CLEARABLE: &[&str] = &["stats", "genres", "styles", "bpms", "recaps"];

#[tauri::command]
pub fn clear_data_file(app: AppHandle, name: String) -> Result<(), String> {
    if !CLEARABLE.contains(&name.as_str()) {
        return Err("That file can't be cleared".into());
    }
    remove_json_file(&app, &name)
}

#[tauri::command]
pub fn data_file_sizes(app: AppHandle) -> Result<Vec<(String, u64)>, String> {
    let dir = data_dir(&app)?;
    Ok(CLEARABLE
        .iter()
        .map(|n| {
            let size = std::fs::metadata(dir.join(format!("{n}.json"))).map(|m| m.len()).unwrap_or(0);
            (n.to_string(), size)
        })
        .collect())
}
