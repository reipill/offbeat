//! Exporting a playlist as a .zip (cover, songs, order, name, description) and importing one.
//! The zip is a plain, portable archive:
//!   playlist.json          name, description, cover file, songs in order with their details
//!   cover.jpg / cover.png  the playlist cover (if any)
//!   songs/001 - Artist - Title.ext

use lofty::prelude::*;
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

pub const FORMAT_ID: &str = "offbeat-playlist";

/// Average bitrate (kbps) of each audio file, None when it can't be read.
#[tauri::command]
pub async fn audio_bitrates(paths: Vec<String>) -> Vec<Option<u32>> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .iter()
            .map(|p| {
                let f = lofty::probe::Probe::open(p).ok()?.read().ok()?;
                f.properties().audio_bitrate().or(f.properties().overall_bitrate()).filter(|b| *b > 0)
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SongMeta {
    title: String,
    artists: Vec<String>,
    #[serde(default)]
    album: Option<String>,
    #[serde(default)]
    album_artist: Option<String>,
    #[serde(default)]
    track_number: Option<u32>,
    #[serde(default)]
    year: Option<String>,
    #[serde(default)]
    duration_ms: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSong {
    path: String,
    meta: SongMeta,
    /// Bitrate of the source file (kbps); conversions never go above it.
    source_kbps: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    name: String,
    description: String,
    /// http(s) URL, "local:<path>" or a plain path.
    cover: Option<String>,
    songs: Vec<ExportSong>,
    /// "original", "mp3", "m4a" or "opus".
    format: String,
    /// Target bitrate (kbps) when converting.
    kbps: Option<u32>,
    ffmpeg: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u32,
    name: String,
    description: String,
    cover: Option<String>,
    songs: Vec<ManifestSong>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestSong {
    file: String,
    #[serde(flatten)]
    meta: SongMeta,
}

#[derive(Serialize, Clone)]
struct ExportProgress {
    done: usize,
    total: usize,
}

pub fn safe_name(s: &str, max: usize) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    let cut: String = trimmed.chars().take(max).collect();
    if cut.is_empty() { "Untitled".into() } else { cut }
}

pub fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let mut p = dir.join(format!("{stem}.{ext}"));
    let mut n = 2;
    while p.exists() {
        p = dir.join(format!("{stem} ({n}).{ext}"));
        n += 1;
    }
    p
}

async fn cover_bytes(src: &str) -> Option<(Vec<u8>, &'static str)> {
    let bytes = if src.starts_with("http://") || src.starts_with("https://") {
        reqwest::get(src).await.ok()?.error_for_status().ok()?.bytes().await.ok()?.to_vec()
    } else {
        std::fs::read(src.strip_prefix("local:").unwrap_or(src)).ok()?
    };
    let ext = match bytes.as_slice() {
        [0x89, b'P', b'N', b'G', ..] => "png",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "webp",
        _ => "jpg",
    };
    Some((bytes, ext))
}

/// Converts one song with FFmpeg into `out`, at `kbps` (already capped to the source bitrate).
async fn convert(app: &AppHandle, ffmpeg: &PathBuf, input: &str, out: &Path, format: &str, kbps: u32) -> Result<(), String> {
    let mut cmd = crate::tools::command(app, ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-y", "-i"]).arg(input);
    cmd.args(["-map", "0:a:0", "-map_metadata", "0", "-vn"]);
    let rate = format!("{kbps}k");
    match format {
        "mp3" => cmd.args(["-c:a", "libmp3lame", "-b:a", rate.as_str(), "-id3v2_version", "3"]),
        "m4a" => cmd.args(["-c:a", "aac", "-b:a", rate.as_str(), "-movflags", "+faststart"]),
        "opus" => cmd.args(["-c:a", "libopus", "-b:a", rate.as_str()]),
        _ => return Err("Unknown format".into()),
    };
    let res = cmd.arg(out).output().await.map_err(|e| format!("Couldn't run FFmpeg: {e}"))?;
    if !res.status.success() {
        let err = String::from_utf8_lossy(&res.stderr);
        return Err(err.lines().last().unwrap_or("FFmpeg failed").to_string());
    }
    Ok(())
}

/// Writes the playlist zip to the Downloads folder and returns its path.
#[tauri::command]
pub async fn export_playlist_zip(app: AppHandle, req: ExportRequest) -> Result<String, String> {
    let downloads = app.path().download_dir().map_err(|e| format!("Couldn't find the Downloads folder: {e}"))?;
    std::fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;
    let converting = req.format != "original";
    let ffmpeg = if converting {
        Some(crate::tools::resolve(&app, req.ffmpeg.as_deref(), "ffmpeg").ok_or("Converting needs FFmpeg. See Settings for how to install it.")?)
    } else {
        None
    };
    let target = req.kbps.unwrap_or(192).clamp(32, 320);
    let tmp = crate::storage::data_dir(&app)?.join("export-tmp");
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;

    let zip_path = unique_path(&downloads, &safe_name(&req.name, 120), "zip");
    let part = zip_path.with_extension("zip.part");
    let result: Result<(), String> = async {
        let file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
        let mut zip = zip::ZipWriter::new(file);
        // Audio is already compressed: store it as-is (fast); deflate only the small text file.
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored).large_file(true);
        let deflated = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        let mut cover_name = None;
        if let Some(src) = req.cover.as_deref().filter(|s| !s.is_empty()) {
            if let Some((bytes, ext)) = cover_bytes(src).await {
                let name = format!("cover.{ext}");
                zip.start_file(name.as_str(), stored).map_err(|e| e.to_string())?;
                zip.write_all(&bytes).map_err(|e| e.to_string())?;
                cover_name = Some(name);
            }
        }

        let total = req.songs.len();
        let mut entries = Vec::new();
        for (i, song) in req.songs.iter().enumerate() {
            let src = Path::new(&song.path);
            if !src.is_file() {
                continue;
            }
            let artist = song.meta.artists.first().cloned().unwrap_or_else(|| "Unknown".into());
            let stem = format!("{:03} - {}", i + 1, safe_name(&format!("{artist} - {}", song.meta.title), 150));
            let (data_path, ext) = if let (Some(ff), true) = (ffmpeg.as_ref(), converting) {
                // Never above the source's own bitrate.
                let kbps = song.source_kbps.map(|s| target.min(s.max(32))).unwrap_or(target);
                let ext = req.format.as_str();
                let out = tmp.join(format!("{i}.{ext}"));
                convert(&app, ff, &song.path, &out, ext, kbps).await.map_err(|e| format!("{}: {e}", song.meta.title))?;
                (out, ext.to_string())
            } else {
                let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("m4a").to_lowercase();
                (src.to_path_buf(), ext)
            };
            let name = format!("songs/{stem}.{ext}");
            zip.start_file(name.as_str(), stored).map_err(|e| e.to_string())?;
            let mut f = std::fs::File::open(&data_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, &mut zip).map_err(|e| e.to_string())?;
            if converting {
                let _ = std::fs::remove_file(&data_path);
            }
            entries.push(ManifestSong { file: name, meta: song.meta.clone() });
            let _ = app.emit("export-progress", ExportProgress { done: i + 1, total });
        }

        let manifest = Manifest {
            format: FORMAT_ID.into(),
            version: 1,
            name: req.name.clone(),
            description: req.description.clone(),
            cover: cover_name,
            songs: entries,
        };
        zip.start_file("playlist.json", deflated).map_err(|e| e.to_string())?;
        zip.write_all(serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?.as_bytes()).map_err(|e| e.to_string())?;
        zip.finish().map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    let _ = std::fs::remove_dir_all(&tmp);
    match result {
        Ok(()) => {
            std::fs::rename(&part, &zip_path).map_err(|e| e.to_string())?;
            Ok(zip_path.to_string_lossy().into_owned())
        }
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            Err(e)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedSong {
    path: String,
    #[serde(flatten)]
    meta: SongMeta,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedPlaylist {
    name: String,
    description: String,
    cover_path: Option<String>,
    songs: Vec<ImportedSong>,
}

const AUDIO_EXT: &[&str] = &["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "webm", "wma", "aiff", "aif"];

/// Unpacks a playlist zip: songs go into a folder inside the music folder, the cover into the
/// app data folder. Zips without playlist.json still work (songs in name order).
#[tauri::command]
pub async fn import_playlist_zip(app: AppHandle, zip_path: String, music_dir: String) -> Result<ImportedPlaylist, String> {
    let covers = crate::storage::data_dir(&app)?.join("covers");
    tauri::async_runtime::spawn_blocking(move || -> Result<ImportedPlaylist, String> {
        let file = std::fs::File::open(&zip_path).map_err(|e| format!("Couldn't open the zip: {e}"))?;
        let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("That isn't a readable zip file: {e}"))?;

        let manifest: Option<Manifest> = match zip.by_name("playlist.json") {
            Ok(mut f) => {
                let mut s = String::new();
                f.read_to_string(&mut s).map_err(|e| e.to_string())?;
                Some(serde_json::from_str(&s).map_err(|e| format!("playlist.json is damaged: {e}"))?)
            }
            Err(_) => None,
        };
        let fallback_name = Path::new(&zip_path).file_stem().and_then(|s| s.to_str()).unwrap_or("Imported playlist").to_string();
        let name = manifest.as_ref().map(|m| m.name.clone()).filter(|n| !n.trim().is_empty()).unwrap_or(fallback_name);
        let description = manifest.as_ref().map(|m| m.description.clone()).unwrap_or_default();

        // Where the songs go: <music folder>/<playlist name>/ (a new folder if that name is taken).
        let base = Path::new(&music_dir);
        let mut dest = base.join(safe_name(&name, 100));
        let mut n = 2;
        while dest.exists() {
            dest = base.join(format!("{} ({n})", safe_name(&name, 100)));
            n += 1;
        }
        std::fs::create_dir_all(&dest).map_err(|e| format!("Couldn't create a folder in your music folder: {e}"))?;

        // Which entries to unpack, in playlist order.
        let mut wanted: Vec<(String, Option<SongMeta>)> = match &manifest {
            Some(m) => m.songs.iter().map(|s| (s.file.clone(), Some(s.meta.clone()))).collect(),
            None => {
                let mut names: Vec<String> = (0..zip.len())
                    .filter_map(|i| zip.by_index(i).ok().map(|f| f.name().to_string()))
                    .filter(|n| AUDIO_EXT.iter().any(|e| n.to_lowercase().ends_with(&format!(".{e}"))))
                    .collect();
                names.sort();
                names.into_iter().map(|n| (n, None)).collect()
            }
        };
        wanted.retain(|(n, _)| !n.contains(".."));

        let mut songs = Vec::new();
        for (entry, meta) in wanted {
            let Ok(mut f) = zip.by_name(&entry) else { continue };
            let file_name = Path::new(&entry).file_name().and_then(|s| s.to_str()).unwrap_or("song").to_string();
            let out = dest.join(safe_name(&file_name, 180));
            let mut w = std::fs::File::create(&out).map_err(|e| e.to_string())?;
            std::io::copy(&mut f, &mut w).map_err(|e| e.to_string())?;
            drop(w);
            let meta = meta.unwrap_or_else(|| {
                let stem = Path::new(&file_name).file_stem().and_then(|s| s.to_str()).unwrap_or("Unknown").to_string();
                SongMeta { title: stem, artists: vec!["Unknown artist".into()], album: None, album_artist: None, track_number: None, year: None, duration_ms: None }
            });
            let mut meta = meta;
            if meta.duration_ms.is_none() {
                if let Ok(tf) = lofty::probe::Probe::open(&out).and_then(|p| p.read()) {
                    meta.duration_ms = Some(tf.properties().duration().as_millis() as u64);
                }
            }
            songs.push(ImportedSong { path: out.to_string_lossy().into_owned(), meta });
        }

        let mut cover_path = None;
        if let Some(c) = manifest.as_ref().and_then(|m| m.cover.clone()).filter(|c| !c.contains("..")) {
            if let Ok(mut f) = zip.by_name(&c) {
                std::fs::create_dir_all(&covers).map_err(|e| e.to_string())?;
                let ext = Path::new(&c).extension().and_then(|e| e.to_str()).unwrap_or("jpg");
                let stem: String = {
                    use rand::Rng;
                    let mut rng = rand::thread_rng();
                    (0..16).map(|_| format!("{:x}", rng.gen_range(0..16))).collect()
                };
                let out = covers.join(format!("{stem}.{ext}"));
                let mut w = std::fs::File::create(&out).map_err(|e| e.to_string())?;
                std::io::copy(&mut f, &mut w).map_err(|e| e.to_string())?;
                cover_path = Some(out.to_string_lossy().into_owned());
            }
        }
        if songs.is_empty() {
            let _ = std::fs::remove_dir(&dest);
            return Err("No songs were found in that zip.".into());
        }
        Ok(ImportedPlaylist { name, description, cover_path, songs })
    })
    .await
    .map_err(|e| e.to_string())?
}
