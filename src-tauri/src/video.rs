//! Music videos for songs: downloaded with yt-dlp or imported from a file, and kept in a
//! "Music videos" folder inside the music folder.
//!
//! Every video is re-encoded once, without its sound (that's kept in a file beside it), at most 720p, H.264 (which
//! every platform's web view plays), and a full picture every few frames, so it can be run
//! backwards while the record is scratched.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

/// Tells downloads of the same video for two songs apart.
static JOB: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// One video is converted at a time: from choosing its file name until it's saved.
static SAVING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Pictures between full ones. Small enough to step backwards smoothly.
const KEY_EVERY: &str = "6";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Stage<'a> {
    track: &'a str,
    /// "downloading" or "converting"
    stage: &'a str,
}

fn folder(music_dir: &str) -> Result<PathBuf, String> {
    if music_dir.trim().is_empty() {
        return Err("Pick a music folder in Settings first.".into());
    }
    let dir = Path::new(music_dir).join("Music videos");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create the Music videos folder: {e}"))?;
    Ok(dir)
}

/// A finished music video.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoFiles {
    path: String,
    /// Its own sound, kept beside it, if it has any.
    audio: Option<String>,
    ms: Option<u64>,
}

/// How long a video or sound file is, as FFmpeg reports it.
async fn length(app: &AppHandle, ffmpeg: &PathBuf, path: &Path) -> Option<u64> {
    let o = crate::tools::command(app, ffmpeg).args(["-hide_banner", "-nostdin", "-i"]).arg(path).output().await.ok()?;
    parse_length(&String::from_utf8_lossy(&o.stderr))
}
fn parse_length(log: &str) -> Option<u64> {
    let t = log.split("Duration:").nth(1)?.trim_start().split(',').next()?;
    let mut n = t.split(':').map(|x| x.trim().parse::<f64>());
    let (h, m, s) = (n.next()?.ok()?, n.next()?.ok()?, n.next()?.ok()?);
    Some(((h * 3600.0 + m * 60.0 + s) * 1000.0) as u64)
}

/// The video without sound, and its sound on its own.
async fn save(app: &AppHandle, ffmpeg: &PathBuf, src: &Path, out: &Path) -> Result<VideoFiles, String> {
    convert(app, ffmpeg, src, out).await?;
    let sound = out.with_extension("m4a");
    let ok = crate::tools::quiet_command(app, ffmpeg)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"])
        .arg(src)
        .args(["-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
        .arg(&sound)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !ok {
        let _ = std::fs::remove_file(&sound); // no sound in it
    }
    Ok(VideoFiles { path: out.to_string_lossy().into_owned(), audio: ok.then(|| sound.to_string_lossy().into_owned()), ms: length(app, ffmpeg, out).await })
}

/// How long a music video is, in milliseconds.
#[tauri::command]
pub async fn video_length(app: AppHandle, path: String, ffmpeg: Option<String>) -> Result<Option<u64>, String> {
    let ff = tools(&app, ffmpeg.as_deref())?;
    Ok(length(&app, &ff, Path::new(&path)).await)
}

async fn convert(app: &AppHandle, ffmpeg: &PathBuf, src: &Path, out: &Path) -> Result<(), String> {
    let part = out.with_extension("part.mp4");
    let run = |codec: &'static [&'static str]| {
        let mut cmd = crate::tools::quiet_command(app, ffmpeg);
        cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]).arg(src);
        cmd.args(["-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1"]);
        // Never bigger than 720 lines, never more than 30 pictures a second, even sizes.
        cmd.args(["-vf", "scale=-2:'min(720,trunc(ih/2)*2)',fps='min(30,source_fps)'"]);
        cmd.args(codec);
        cmd.args(["-pix_fmt", "yuv420p", "-g", KEY_EVERY, "-bf", "0", "-movflags", "+faststart", "-f", "mp4"]).arg(&part);
        cmd
    };
    let mut last = String::new();
    for codec in [&["-c:v", "libx264", "-preset", "veryfast", "-crf", "25"][..], &["-c:v", "libopenh264", "-b:v", "2500k"][..], &["-c:v", "h264_videotoolbox", "-b:v", "3000k"][..]] {
        let o = run(codec).output().await.map_err(|e| format!("Couldn't run FFmpeg: {e}"))?;
        if o.status.success() {
            return std::fs::rename(&part, out).map_err(|e| e.to_string());
        }
        last = String::from_utf8_lossy(&o.stderr).lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("FFmpeg failed").trim().to_string();
        let _ = std::fs::remove_file(&part);
        if !String::from_utf8_lossy(&o.stderr).to_lowercase().contains("encoder") {
            break;
        }
    }
    Err(format!("Couldn't convert the video: {last}"))
}

fn tools(app: &AppHandle, ffmpeg: Option<&str>) -> Result<PathBuf, String> {
    crate::tools::resolve(app, ffmpeg, "ffmpeg").ok_or_else(|| "FFmpeg isn't installed. See Settings for how to install it.".into())
}

/// Downloads a YouTube video for a song.
#[tauri::command]
pub async fn video_download(app: AppHandle, track: String, video_id: String, music_dir: String, file_stem: String, yt_dlp: Option<String>, ffmpeg: Option<String>) -> Result<VideoFiles, String> {
    if video_id.len() != 11 || !video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Invalid video id".into());
    }
    let bin = crate::tools::resolve(&app, yt_dlp.as_deref(), "yt-dlp").ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let ff = tools(&app, ffmpeg.as_deref())?;
    let dir = folder(&music_dir)?;
    let work = crate::storage::data_dir(&app)?.join("video-tmp").join(format!("{video_id}-{}", JOB.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let result = async {
        let _ = app.emit("video-stage", Stage { track: &track, stage: "downloading" });
        let out = crate::tools::command(&app, &bin)
            .args(["-f", "bv*[height<=720][vcodec^=avc1]+ba/bv*[height<=720]+ba/b[height<=720]/bv*+ba/b/bv*", "--merge-output-format", "mkv"])
            .args(["--no-playlist", "--no-warnings", "--no-progress", "--force-overwrites", "--encoding", "utf-8"])
            .arg("--ffmpeg-location")
            .arg(&ff)
            .arg("-o")
            .arg(work.join("video.%(ext)s"))
            .arg(format!("https://www.youtube.com/watch?v={video_id}"))
            .output()
            .await
            .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
        if !out.status.success() {
            return Err(crate::downloader::tail(&out.stderr));
        }
        let src = std::fs::read_dir(&work)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .find(|p| p.is_file() && !matches!(p.extension().and_then(|e| e.to_str()), Some("part" | "ytdl")))
            .ok_or("The download finished but the video wasn't found")?;
        let _ = app.emit("video-stage", Stage { track: &track, stage: "converting" });
        let _one = SAVING.lock().await;
    let target = crate::share::unique_path(&dir, &crate::share::safe_name(&file_stem, 150), "mp4");
        save(&app, &ff, &src, &target).await
    }
    .await;
    let _ = std::fs::remove_dir_all(&work);
    result
}

/// Copies (converted) a video file the user picked. The original isn't changed.
#[tauri::command]
pub async fn video_import(app: AppHandle, track: String, path: String, music_dir: String, file_stem: String, ffmpeg: Option<String>) -> Result<VideoFiles, String> {
    let ff = tools(&app, ffmpeg.as_deref())?;
    let src = Path::new(&path);
    if !src.is_file() {
        return Err("That file isn't there any more.".into());
    }
    let dir = folder(&music_dir)?;
    let _ = app.emit("video-stage", Stage { track: &track, stage: "converting" });
    let _one = SAVING.lock().await;
    let target = crate::share::unique_path(&dir, &crate::share::safe_name(&file_stem, 150), "mp4");
    save(&app, &ff, src, &target).await
}

/// A music video's bytes. On macOS and Linux the web view plays videos from memory, like songs.
#[tauri::command]
pub async fn video_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let p = Path::new(&path);
    let in_folder = p.parent().and_then(|d| d.file_name()).map(|n| n == "Music videos").unwrap_or(false);
    if !in_folder || p.extension().and_then(|e| e.to_str()) != Some("mp4") {
        return Err("Not a music video".into());
    }
    std::fs::read(p).map(tauri::ipc::Response::new).map_err(|e| format!("Couldn't read the video: {e}"))
}

/// Pictures a second, and seconds per batch, for `video_frames` (the app counts on the same numbers).
const FRAME_FPS: u32 = 24;
const BATCH_SECS: u32 = 2;

/// Splits a run of JPEGs into single pictures.
fn split_jpegs(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut i = 2;
    while i + 4 < data.len() {
        // One picture ends right where the next begins.
        if data[i..i + 5] == [0xFF, 0xD9, 0xFF, 0xD8, 0xFF] {
            out.push(&data[start..i + 2]);
            start = i + 2;
            i += 4;
        }
        i += 1;
    }
    if data.len() > start + 4 {
        out.push(&data[start..]);
    }
    out
}

/// Two seconds of a music video as pictures: a count, then each picture's length and bytes. For web
/// views whose own video player can't be relied on (Linux). Empty past the end of the video.
#[tauri::command]
pub async fn video_frames(app: AppHandle, path: String, batch: u32, height: u32, ffmpeg: Option<String>) -> Result<tauri::ipc::Response, String> {
    let ff = tools(&app, ffmpeg.as_deref())?;
    let height = height.clamp(120, 720) / 2 * 2;
    if batch > 100_000 {
        return Err("Bad position".into());
    }
    // Two threads and low priority: a burst on every core made the music click.
    let out = crate::tools::quiet_command(&app, &ff)
        .args(["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "2", "-filter_threads", "1", "-ss", &(batch * BATCH_SECS).to_string(), "-i"])
        .arg(&path)
        .args(["-t", &BATCH_SECS.to_string(), "-an", "-vf", &format!("fps={FRAME_FPS},scale=-2:{height}")])
        .args(["-frames:v", &(FRAME_FPS * BATCH_SECS).to_string(), "-q:v", "4", "-c:v", "mjpeg", "-f", "image2pipe", "-"])
        .output()
        .await
        .map_err(|e| format!("Couldn't run FFmpeg: {e}"))?;
    let pics = split_jpegs(&out.stdout);
    let mut body = Vec::with_capacity(out.stdout.len() + 4 + pics.len() * 4);
    body.extend((pics.len() as u32).to_le_bytes());
    for p in &pics {
        body.extend((p.len() as u32).to_le_bytes());
        body.extend_from_slice(p);
    }
    Ok(tauri::ipc::Response::new(body))
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_length() {
        assert_eq!(super::parse_length("Input #0\n  Duration: 00:03:42.50, start: 0.0"), Some(222_500));
        assert_eq!(super::parse_length("  Duration: N/A, bitrate"), None);
    }

    #[test]
    fn splits_pictures() {
        let a = [0xFF, 0xD8, 0xFF, 1, 2, 3, 0xFF, 0xD9];
        let two = [a, a].concat();
        assert_eq!(super::split_jpegs(&two), vec![&a[..], &a[..]]);
        assert_eq!(super::split_jpegs(&a).len(), 1);
        assert!(super::split_jpegs(&[]).is_empty());
    }
}
