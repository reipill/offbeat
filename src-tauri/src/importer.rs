//! Importing audio files from the user's computer into the music folder.

use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use rand::{distributions::Alphanumeric, Rng};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

const AUDIO_EXT: &[&str] = &["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "wma", "aiff", "aif", "alac"];
const MAX_FILES: usize = 10_000;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTrack {
    path: String,
    title: String,
    artists: Vec<String>,
    album: Option<String>,
    album_artist: Option<String>,
    track_number: Option<u32>,
    year: Option<String>,
    duration_ms: u64,
    cover_path: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    tracks: Vec<ImportedTrack>,
    failed: Vec<String>,
}

fn is_audio(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| AUDIO_EXT.contains(&e.to_lowercase().as_str()))
        .unwrap_or(false)
}

fn collect(p: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if out.len() >= MAX_FILES || depth > 12 {
        return;
    }
    if p.is_file() {
        if is_audio(p) {
            out.push(p.to_path_buf());
        }
    } else if p.is_dir() {
        if let Ok(rd) = std::fs::read_dir(p) {
            let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
            entries.sort();
            for e in entries {
                collect(&e, out, depth + 1);
            }
        }
    }
}

fn random_id() -> String {
    rand::thread_rng().sample_iter(&Alphanumeric).take(12).map(char::from).collect()
}

/// Copy into <music>/Imported, unless the file already lives in the music folder.
fn place(src: &Path, music_dir: &Path) -> Result<PathBuf, String> {
    let src_c = src.canonicalize().map_err(|e| e.to_string())?;
    if let Ok(md) = music_dir.canonicalize() {
        if src_c.starts_with(&md) {
            return Ok(src_c);
        }
    }
    let dest_dir = music_dir.join("Imported");
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let name = src.file_name().ok_or("bad file name")?.to_string_lossy().into_owned();
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = src.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
    let mut dest = dest_dir.join(&name);
    let mut n = 2;
    while dest.exists() {
        dest = dest_dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
    Ok(dest)
}

fn read_one(src: &Path, music_dir: &Path, covers: &Path) -> Result<ImportedTrack, String> {
    let file = Probe::open(src).map_err(|e| e.to_string())?.read().map_err(|e| e.to_string())?;
    let duration_ms = file.properties().duration().as_millis() as u64;
    let tag = file.primary_tag().or_else(|| file.first_tag());

    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    // Filename fallback: "Artist - Title"
    let (file_artist, file_title) = match stem.split_once(" - ") {
        Some((a, t)) => (Some(a.trim().to_string()), t.trim().to_string()),
        None => (None, stem.clone()),
    };

    let get = |k: ItemKey| tag.and_then(|t| t.get_string(&k)).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let title = get(ItemKey::TrackTitle).unwrap_or(file_title);
    let artists: Vec<String> = get(ItemKey::TrackArtist)
        .or(file_artist)
        .map(|a| a.split(';').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect())
        .filter(|v: &Vec<String>| !v.is_empty())
        .unwrap_or_else(|| vec!["Unknown artist".into()]);
    let year = get(ItemKey::Year)
        .or_else(|| get(ItemKey::RecordingDate))
        .map(|y| y.chars().take(4).collect::<String>());

    let cover_path = tag
        .and_then(|t| t.pictures().iter().find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront).or(t.pictures().first()))
        .and_then(|pic| {
            let ext = match pic.mime_type() {
                Some(lofty::picture::MimeType::Png) => "png",
                _ => "jpg",
            };
            let path = covers.join(format!("{}.{ext}", random_id()));
            std::fs::write(&path, pic.data()).ok()?;
            Some(path.to_string_lossy().into_owned())
        });

    let placed = place(src, music_dir)?;
    Ok(ImportedTrack {
        path: placed.to_string_lossy().into_owned(),
        title,
        artists,
        album: get(ItemKey::AlbumTitle),
        album_artist: get(ItemKey::AlbumArtist),
        track_number: tag.and_then(|t| t.track()),
        year,
        duration_ms,
        cover_path,
    })
}

/// Paths may be files or folders (scanned recursively for audio files).
#[tauri::command]
pub async fn import_audio(app: AppHandle, paths: Vec<String>, music_dir: String) -> Result<ImportResult, String> {
    if music_dir.trim().is_empty() {
        return Err("Choose a music folder in Settings first.".into());
    }
    let covers = crate::storage::data_dir(&app)?.join("covers");
    std::fs::create_dir_all(&covers).map_err(|e| e.to_string())?;
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        for p in &paths {
            collect(Path::new(p), &mut files, 0);
        }
        let music = PathBuf::from(&music_dir);
        let mut tracks = Vec::new();
        let mut failed = Vec::new();
        for f in files {
            match read_one(&f, &music, &covers) {
                Ok(t) => tracks.push(t),
                Err(e) => failed.push(format!("{}: {e}", f.display())),
            }
        }
        Ok(ImportResult { tracks, failed })
    })
    .await
    .map_err(|e| e.to_string())?
}
