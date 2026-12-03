//! Writing metadata + cover art into audio files.

use lofty::config::WriteOptions;
use lofty::picture::{MimeType, Picture, PictureType};
use lofty::prelude::*;
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TagData {
    title: String,
    artists: Vec<String>,
    album: Option<String>,
    album_artist: Option<String>,
    track_number: Option<u32>,
    year: Option<String>,
    cover_url: Option<String>,
    /// Plain or LRC lyrics to embed; None leaves existing lyrics alone.
    lyrics: Option<String>,
    /// Tempo; None leaves an existing BPM tag alone.
    #[serde(default)]
    bpm: Option<u32>,
}

/// Sets the BPM tag (TBPM in MP3s, tmpo in M4As, BPM in Ogg/Opus/FLAC).
fn set_bpm(tag: &mut Tag, bpm: u32) {
    let v = bpm.to_string();
    tag.remove_key(&ItemKey::IntegerBpm);
    tag.remove_key(&ItemKey::Bpm);
    if !tag.insert_text(ItemKey::IntegerBpm, v.clone()) {
        tag.insert_text(ItemKey::Bpm, v);
    }
}

fn sniff_mime(bytes: &[u8]) -> Option<MimeType> {
    match bytes {
        [0xFF, 0xD8, ..] => Some(MimeType::Jpeg),
        [0x89, b'P', b'N', b'G', ..] => Some(MimeType::Png),
        _ => None,
    }
}

async fn fetch_cover(url: &str) -> Option<(Vec<u8>, MimeType)> {
    let bytes = reqwest::get(url).await.ok()?.error_for_status().ok()?.bytes().await.ok()?;
    let mime = sniff_mime(&bytes)?; // skip formats players don't handle well (e.g. webp)
    Some((bytes.to_vec(), mime))
}

fn write_sync(path: &str, t: &TagData, cover: Option<(Vec<u8>, MimeType)>) -> Result<(), String> {
    let mut file = Probe::open(path)
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| format!("Couldn't read audio file: {e}"))?;
    if file.primary_tag().is_none() {
        let tag_type = file.primary_tag_type();
        file.insert_tag(Tag::new(tag_type));
    }
    let tag = file.primary_tag_mut().ok_or("No tag")?;

    let set = |tag: &mut Tag, key: ItemKey, val: Option<&str>| match val.map(str::trim).filter(|v| !v.is_empty()) {
        Some(v) => {
            tag.insert_text(key, v.to_string());
        }
        None => tag.remove_key(&key),
    };
    set(tag, ItemKey::TrackTitle, Some(&t.title));
    set(tag, ItemKey::TrackArtist, Some(&t.artists.join("; ")));
    set(tag, ItemKey::AlbumTitle, t.album.as_deref());
    set(tag, ItemKey::AlbumArtist, t.album_artist.as_deref());
    set(tag, ItemKey::Year, t.year.as_deref());
    set(tag, ItemKey::RecordingDate, t.year.as_deref());
    match t.track_number {
        Some(n) if n > 0 => tag.set_track(n),
        _ => tag.remove_track(),
    }
    if let Some(l) = t.lyrics.as_deref() {
        set(tag, ItemKey::Lyrics, Some(l));
    }
    if let Some(b) = t.bpm.filter(|b| *b > 0) {
        set_bpm(tag, b);
    }
    if let Some((data, mime)) = cover {
        tag.remove_picture_type(PictureType::CoverFront);
        tag.push_picture(Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, data));
    }
    file.save_to_path(path, WriteOptions::default()).map_err(|e| format!("Couldn't write tags: {e}"))
}

#[tauri::command]
pub async fn write_tags(path: String, tags: TagData) -> Result<(), String> {
    let cover = match tags.cover_url.as_deref() {
        Some(url) if url.starts_with("http") => fetch_cover(url).await,
        // Covers extracted from imported files: "local:<path>"
        Some(url) if url.starts_with("local:") => std::fs::read(&url[6..])
            .ok()
            .and_then(|b| sniff_mime(&b).map(|m| (b, m))),
        _ => None,
    };
    tokio::task::spawn_blocking(move || write_sync(&path, &tags, cover))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes only the BPM tag (used after the tempo is measured), leaving everything else as is.
#[tauri::command]
pub async fn write_bpm(path: String, bpm: u32) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let mut file = Probe::open(&path)
            .map_err(|e| e.to_string())?
            .read()
            .map_err(|e| format!("Couldn't read audio file: {e}"))?;
        if file.primary_tag().is_none() {
            let tag_type = file.primary_tag_type();
            file.insert_tag(Tag::new(tag_type));
        }
        let tag = file.primary_tag_mut().ok_or("No tag")?;
        set_bpm(tag, bpm);
        file.save_to_path(&path, WriteOptions::default()).map_err(|e| format!("Couldn't write tags: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}
