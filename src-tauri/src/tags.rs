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
    /// Genre; None leaves an existing genre alone.
    #[serde(default)]
    genre: Option<String>,
    /// Style (a narrower genre; foobar2000 has a "Style" view). None leaves it alone.
    #[serde(default)]
    style: Option<String>,
}

/// Writes the STYLE field the way each format keeps custom fields: a TXXX frame (MP3), an iTunes
/// "----:com.apple.iTunes:STYLE" atom (M4A) or a STYLE comment (Ogg, Opus, FLAC). This is the
/// field foobar2000's "Style" view reads.
fn write_style(path: &str, style: &str) -> Result<(), String> {
    use lofty::config::ParseOptions;
    use lofty::file::AudioFile;
    let ext = std::path::Path::new(path).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut f = std::fs::OpenOptions::new().read(true).write(true).open(path).map_err(|e| e.to_string())?;
    let opts = ParseOptions::new();
    let err = |e: lofty::error::LoftyError| format!("Couldn't write the style: {e}");
    let style = style.to_string();
    match ext.as_str() {
        "m4a" | "mp4" | "aac" => {
            use lofty::mp4::{Atom, AtomData, AtomIdent, Ilst, Mp4File};
            let mut file = Mp4File::read_from(&mut f, opts).map_err(err)?;
            let mut ilst = file.ilst().cloned().unwrap_or_else(Ilst::default);
            ilst.replace_atom(Atom::new(
                AtomIdent::Freeform { mean: "com.apple.iTunes".into(), name: "STYLE".into() },
                AtomData::UTF8(style),
            ));
            file.set_ilst(ilst);
            file.save_to(&mut f, WriteOptions::default()).map_err(err)
        }
        "mp3" => {
            use lofty::id3::v2::Id3v2Tag;
            use lofty::mpeg::MpegFile;
            let mut file = MpegFile::read_from(&mut f, opts).map_err(err)?;
            let mut tag = file.id3v2().cloned().unwrap_or_else(Id3v2Tag::default);
            tag.insert_user_text("STYLE".to_string(), style);
            file.set_id3v2(tag);
            file.save_to(&mut f, WriteOptions::default()).map_err(err)
        }
        "opus" => {
            let mut file = lofty::ogg::OpusFile::read_from(&mut f, opts).map_err(err)?;
            file.vorbis_comments_mut().insert("STYLE".to_string(), style);
            file.save_to(&mut f, WriteOptions::default()).map_err(err)
        }
        "ogg" => {
            let mut file = lofty::ogg::VorbisFile::read_from(&mut f, opts).map_err(err)?;
            file.vorbis_comments_mut().insert("STYLE".to_string(), style);
            file.save_to(&mut f, WriteOptions::default()).map_err(err)
        }
        "flac" => {
            // FLAC keeps Vorbis comments, which take any field name through the regular tag.
            drop(f);
            use lofty::tag::{ItemValue, TagItem};
            let mut file = Probe::open(path).map_err(err)?.read().map_err(err)?;
            let tag = file.primary_tag_mut().ok_or("No tag")?;
            tag.insert_unchecked(TagItem::new(ItemKey::Unknown("STYLE".into()), ItemValue::Text(style)));
            file.save_to_path(path, WriteOptions::default()).map_err(err)
        }
        // Other formats have no common place for it.
        _ => Ok(()),
    }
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
    if let Some(g) = t.genre.as_deref().map(str::trim).filter(|g| !g.is_empty()) {
        tag.insert_text(ItemKey::Genre, g.to_string());
    }
    // One cover per file. M4A covers carry no "front cover" type, so removing by type missed them
    // and every rewrite added another copy; all old pictures are removed instead.
    if let Some((data, mime)) = cover {
        while tag.picture_count() > 0 {
            tag.remove_picture(0);
        }
        tag.push_picture(Picture::new_unchecked(PictureType::CoverFront, Some(mime), None, data));
    } else {
        // No new cover: keep the first one, and drop extra copies left by older versions.
        while tag.picture_count() > 1 {
            tag.remove_picture(tag.picture_count() as usize - 1);
        }
    }
    file.save_to_path(path, WriteOptions::default()).map_err(|e| format!("Couldn't write tags: {e}"))?;
    if let Some(s) = t.style.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        write_style(path, s)?;
    }
    Ok(())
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

#[cfg(test)]
mod style_tests {
    /// Needs sample files at /tmp/st/t.{m4a,mp3,opus,flac} (e.g. made with ffmpeg). Run with --ignored.
    #[test]
    #[ignore]
    fn writes_style() {
        for e in ["m4a", "mp3", "opus", "flac"] {
            super::write_style(&format!("/tmp/st/t.{e}"), "J-Rock").unwrap();
        }
    }
}

#[cfg(test)]
mod cover_tests {
    fn pictures(path: &str) -> usize {
        use lofty::prelude::*;
        let f = lofty::probe::Probe::open(path).unwrap().read().unwrap();
        f.primary_tag().map(|t| t.pictures().len()).unwrap_or(0)
    }
    /// Needs /tmp/st/c.m4a and /tmp/st/cov.jpg (e.g. made with ffmpeg). Run with --ignored.
    #[test]
    #[ignore]
    fn rewriting_keeps_one_cover() {
        let p = "/tmp/st/c.m4a";
        let bytes = std::fs::read("/tmp/st/cov.jpg").unwrap();
        let t: super::TagData = serde_json::from_value(serde_json::json!({"title":"x","artists":["a"],"album":null,"albumArtist":null,"trackNumber":null,"year":null,"coverUrl":null,"lyrics":null})).unwrap();
        for _ in 0..3 {
            super::write_sync(p, &t, Some((bytes.clone(), lofty::picture::MimeType::Jpeg))).unwrap();
        }
        assert_eq!(pictures(p), 1);
        // Without a new cover, duplicates left by older versions are cleaned up too.
        use lofty::prelude::*;
        let mut f = lofty::probe::Probe::open(p).unwrap().read().unwrap();
        let pic = f.primary_tag().unwrap().pictures()[0].clone();
        f.primary_tag_mut().unwrap().push_picture(pic);
        f.save_to_path(p, lofty::config::WriteOptions::default()).unwrap();
        assert_eq!(pictures(p), 2);
        super::write_sync(p, &t, None).unwrap();
        assert_eq!(pictures(p), 1);
    }
}
