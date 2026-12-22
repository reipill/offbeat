//! Extra commands: cover colors, raw file bytes (for audio analysis), YouTube streaming
//! URLs and YouTube Music radio lists, and saving custom playlist covers.

use serde::Serialize;
use std::time::Duration;
use tauri::AppHandle;

// ------------------------------------------------------------------ cover color

async fn image_bytes(src: &str) -> Result<Vec<u8>, String> {
    if src.starts_with("https://") || src.starts_with("http://") {
        let resp = reqwest::Client::builder()
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?
            .get(src)
            .header("User-Agent", "Offbeat/0.1 (personal music player)")
            .send()
            .await
            .map_err(|e| format!("Request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Image request failed ({})", resp.status()));
        }
        return resp.bytes().await.map(|b| b.to_vec()).map_err(|e| e.to_string());
    }
    let path = src.strip_prefix("local:").unwrap_or(src);
    std::fs::read(path).map_err(|e| format!("Couldn't read image: {e}"))
}

fn rgb_to_hsv(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let d = max - min;
    let h = if d == 0.0 {
        0.0
    } else if max == r {
        60.0 * (((g - b) / d) % 6.0)
    } else if max == g {
        60.0 * ((b - r) / d + 2.0)
    } else {
        60.0 * ((r - g) / d + 4.0)
    };
    let h = if h < 0.0 { h + 360.0 } else { h };
    let s = if max == 0.0 { 0.0 } else { d / max };
    (h, s, max)
}

/// A picture's bytes, for drawing it into an image the app makes (web pictures drawn directly
/// would block saving the result).
#[tauri::command]
pub async fn image_bytes_of(src: String) -> Result<tauri::ipc::Response, String> {
    let bytes = image_bytes(&src).await?;
    // Only real pictures, never other files.
    image::guess_format(&bytes).map_err(|_| "That isn't a picture")?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Saves a PNG the app drew to where the user chose (in the "path" header, percent-encoded).
#[tauri::command]
pub fn save_png(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let raw = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("No file name")?;
    let mut path = url::form_urlencoded::parse(format!("p={raw}").as_bytes()).next().map(|(_, v)| v.into_owned()).ok_or("No file name")?;
    if !path.to_lowercase().ends_with(".png") {
        path.push_str(".png");
    }
    let bytes = crate::mixtape::body_bytes(request.body())?;
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("That isn't a PNG".into());
    }
    std::fs::write(&path, bytes).map_err(|e| format!("Couldn't save the picture: {e}"))?;
    Ok(path)
}

/// The cover's most prominent vivid color as "#rrggbb" (Spotify-style header color).
#[tauri::command]
pub async fn image_color(src: String) -> Result<String, String> {
    let bytes = image_bytes(&src).await?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("Couldn't decode image: {e}"))?;
    let small = img.thumbnail(48, 48).to_rgb8();

    // 24 hue buckets weighted by saturation and brightness, plus a grey bucket.
    let mut weight = [0f32; 25];
    let mut sum = [[0f32; 3]; 25];
    for p in small.pixels() {
        let (r, g, b) = (p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0);
        let (h, s, v) = rgb_to_hsv(r, g, b);
        let (bucket, w) = if s < 0.18 || v < 0.12 {
            (24, 0.25)
        } else {
            (((h / 15.0) as usize).min(23), s * (0.35 + v) * if v > 0.95 && s < 0.3 { 0.5 } else { 1.0 })
        };
        weight[bucket] += w;
        sum[bucket][0] += r * w;
        sum[bucket][1] += g * w;
        sum[bucket][2] += b * w;
    }
    let mut best = 24;
    for i in 0..24 {
        // Neighbouring buckets count a little, so one hue split across two buckets still wins.
        let score = weight[i] + 0.5 * (weight[(i + 23) % 24] + weight[(i + 1) % 24]);
        let best_score = if best == 24 { weight[24] * 0.6 } else { weight[best] + 0.5 * (weight[(best + 23) % 24] + weight[(best + 1) % 24]) };
        if score > best_score {
            best = i;
        }
    }
    let w = weight[best].max(1e-6);
    let c = [sum[best][0] / w, sum[best][1] / w, sum[best][2] / w];
    Ok(format!(
        "#{:02x}{:02x}{:02x}",
        (c[0] * 255.0).round() as u8,
        (c[1] * 255.0).round() as u8,
        (c[2] * 255.0).round() as u8
    ))
}

/// Up to three of the cover's main colors that are clearly different from each other, most
/// prominent first (for a song's colored vinyl).
#[tauri::command]
pub async fn image_palette(src: String) -> Result<Vec<String>, String> {
    let bytes = image_bytes(&src).await?;
    let img = image::load_from_memory(&bytes).map_err(|e| format!("Couldn't decode image: {e}"))?;
    Ok(palette_of(&img.thumbnail(64, 64).to_rgb8()))
}

fn palette_of(img: &image::RgbImage) -> Vec<String> {
    // 24 hues, then black, grey and white.
    let mut weight = [0f32; 27];
    let mut sum = [[0f32; 3]; 27];
    for p in img.pixels() {
        let (r, g, b) = (p[0] as f32 / 255.0, p[1] as f32 / 255.0, p[2] as f32 / 255.0);
        let (h, s, v) = rgb_to_hsv(r, g, b);
        let (i, w) = if v < 0.16 {
            (24, 0.22)
        } else if s < 0.16 {
            (if v > 0.75 { 26 } else { 25 }, 0.22)
        } else {
            (((h / 15.0) as usize).min(23), s * (0.35 + v))
        };
        weight[i] += w;
        for (k, c) in [r, g, b].into_iter().enumerate() {
            sum[i][k] += c * w;
        }
    }
    let total: f32 = weight.iter().sum::<f32>().max(1e-6);
    let mut order: Vec<usize> = (0..27).collect();
    order.sort_by(|a, b| weight[*b].total_cmp(&weight[*a]));
    let mut picked: Vec<usize> = Vec::new();
    for i in order {
        if picked.len() == 3 || weight[i] / total < 0.03 {
            break;
        }
        let near = |a: usize, b: usize| a < 24 && b < 24 && (a.abs_diff(b)).min(24 - a.abs_diff(b)) < 2;
        if !picked.iter().any(|p| near(*p, i)) {
            picked.push(i);
        }
    }
    picked
        .into_iter()
        .map(|i| {
            let c = |k: usize| (sum[i][k] / weight[i] * 255.0).round() as u8;
            format!("#{:02x}{:02x}{:02x}", c(0), c(1), c(2))
        })
        .collect()
}

// ------------------------------------------------------------------ raw bytes

/// Audio file types Offbeat reads and sends.
pub const AUDIO_EXT: &[&str] = &["mp3", "m4a", "aac", "flac", "ogg", "opus", "wav", "wma", "aiff", "aif", "webm"];

/// Reads an audio file for in-app analysis (tempo, loudness). Binary response, no JSON.
#[tauri::command]
pub fn read_audio_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let p = std::path::Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !AUDIO_EXT.contains(&ext.as_str()) {
        return Err("Not an audio file".into());
    }
    let bytes = std::fs::read(p).map_err(|e| format!("Couldn't read file: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

// ------------------------------------------------------------------ custom covers

/// Copies an image the user picked into the app data folder and returns the new path.
#[tauri::command]
pub fn save_cover(app: AppHandle, path: String) -> Result<String, String> {
    let src = std::path::Path::new(&path);
    let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp") {
        return Err("Pick a PNG, JPG, WEBP, GIF or BMP image".into());
    }
    let dir = crate::storage::data_dir(&app)?.join("covers");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name: String = {
        use rand::Rng;
        let mut rng = rand::thread_rng();
        (0..16).map(|_| format!("{:x}", rng.gen_range(0..16))).collect()
    };
    let target = dir.join(format!("{name}.{ext}"));
    std::fs::copy(src, &target).map_err(|e| format!("Couldn't copy image: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

// ------------------------------------------------------------------ photo albums

/// Image files (PNG, JPG, WEBP, GIF, BMP) in a folder the user picked as a playlist's photo
/// album, sorted by name. Nothing is copied: the app shows them straight from the folder.
#[tauri::command]
pub fn list_images(dir: String) -> Result<Vec<String>, String> {
    let rd = std::fs::read_dir(&dir).map_err(|e| format!("Couldn't open the folder: {e}"))?;
    let mut out: Vec<String> = rd
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| {
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "avif" | "mp4" | "webm" | "mov" | "m4v")
        })
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    out.sort_by_key(|p| p.to_lowercase());
    Ok(out)
}

// ------------------------------------------------------------------ streaming

fn valid_video_id(id: &str) -> bool {
    id.len() == 11 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let err = lines.iter().rev().find(|l| l.contains("ERROR")).copied();
    err.or(lines.last().copied()).unwrap_or("yt-dlp failed").trim().to_string()
}

/// A direct audio URL for a YouTube video, for streaming without downloading.
/// These URLs expire after a few hours, so the app asks again when needed.
#[tauri::command]
pub async fn stream_url(app: AppHandle, video_id: String, yt_dlp: Option<String>) -> Result<String, String> {
    if !valid_video_id(&video_id) {
        return Err("Invalid video id".into());
    }
    let bin = crate::tools::resolve(&app, yt_dlp.as_deref(), "yt-dlp")
        .ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let out = crate::tools::command(&app, &bin)
        .args(["-f", "bestaudio[ext=m4a]/bestaudio/best", "-g", "--no-playlist", "--no-warnings"])
        .arg(format!("https://www.youtube.com/watch?v={video_id}"))
        .output()
        .await
        .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .find(|l| l.starts_with("http"))
        .map(String::from)
        .ok_or_else(|| "yt-dlp didn't return a stream".into())
}

/// Fetches a YouTube song's audio into the "streams" cache (no conversion, so it's quick) and
/// returns the file path. Playing a local copy avoids YouTube's stream URLs, which the webview's
/// audio player often can't open. Cleared with the other caches; removed after a while unused.
#[tauri::command]
pub async fn stream_fetch(app: AppHandle, video_id: String, yt_dlp: Option<String>) -> Result<String, String> {
    if !valid_video_id(&video_id) {
        return Err("Invalid video id".into());
    }
    let dir = crate::storage::data_dir(&app)?.join("cache").join("streams");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let p = e.path();
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
            if stem == video_id && ext != "part" && ext != "ytdl" {
                if let Ok(f) = std::fs::File::options().write(true).open(&p) {
                    let _ = f.set_modified(std::time::SystemTime::now());
                }
                return Ok(p.to_string_lossy().into_owned());
            }
        }
    }
    let bin = crate::tools::resolve(&app, yt_dlp.as_deref(), "yt-dlp")
        .ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let template = dir.join(format!("{video_id}.%(ext)s"));
    let mut cmd = crate::tools::command(&app, &bin);
    // Previews only, so make them tiny: the smallest audio stream YouTube has, squeezed further to
    // 24 kbps mono Opus when FFmpeg is available. Quality doesn't matter here; importing a song
    // downloads it properly.
    cmd.args(["-f", "worstaudio/bestaudio", "--no-playlist", "--no-warnings", "--no-progress"])
        .args(["--no-simulate", "--print", "after_move:filepath", "--encoding", "utf-8"]);
    if let Some(ff) = crate::tools::resolve(&app, None, "ffmpeg") {
        cmd.arg("--ffmpeg-location").arg(ff);
        cmd.args(["-x", "--audio-format", "opus", "--audio-quality", "24K", "--postprocessor-args", "ExtractAudio:-ac 1"]);
    }
    let out = cmd
        .arg("-o")
        .arg(&template)
        .arg(format!("https://www.youtube.com/watch?v={video_id}"))
        .output()
        .await
        .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    let printed = String::from_utf8_lossy(&out.stdout).lines().map(str::trim).filter(|l| !l.is_empty()).last().map(String::from);
    match printed {
        Some(p) if std::path::Path::new(&p).is_file() => Ok(p),
        _ => Err("yt-dlp didn't save the song".into()),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatEntry {
    video_id: String,
    title: String,
    channel: Option<String>,
    duration_sec: Option<f64>,
    thumbnail: Option<String>,
    score: f64,
}

/// Lists a YouTube playlist or a YouTube Music radio ("RDAMVM<id>") without downloading.
#[tauri::command]
pub async fn yt_list(app: AppHandle, url: String, limit: Option<u32>, yt_dlp: Option<String>) -> Result<Vec<FlatEntry>, String> {
    if !url.starts_with("https://www.youtube.com/") && !url.starts_with("https://music.youtube.com/") {
        return Err("Only YouTube lists are supported".into());
    }
    let bin = crate::tools::resolve(&app, yt_dlp.as_deref(), "yt-dlp")
        .ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let n = limit.unwrap_or(25).clamp(1, 100).to_string();
    let out = crate::tools::command(&app, &bin)
        .args(["--flat-playlist", "-J", "--no-warnings", "--yes-playlist", "--playlist-end", n.as_str()])
        .arg(&url)
        .output()
        .await
        .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    let json: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("Unexpected yt-dlp output: {e}"))?;
    let entries = json["entries"].as_array().cloned().unwrap_or_default();
    Ok(entries
        .iter()
        .filter_map(|e| {
            let id = e["id"].as_str()?.to_string();
            if !valid_video_id(&id) {
                return None;
            }
            Some(FlatEntry {
                video_id: id,
                title: e["title"].as_str().unwrap_or_default().to_string(),
                channel: e["channel"].as_str().or(e["uploader"].as_str()).map(String::from),
                duration_sec: e["duration"].as_f64(),
                thumbnail: e["thumbnails"]
                    .as_array()
                    .and_then(|t| t.last())
                    .and_then(|t| t["url"].as_str())
                    .or(e["thumbnail"].as_str())
                    .map(String::from),
                score: 0.0,
            })
        })
        .collect())
}

// ------------------------------------------------------------------ save a cover image

/// Saves a playlist's cover (a web URL like Spotify's, or a picture on this computer) to a
/// file the user picked. The file gets the image's real extension.
#[tauri::command]
pub async fn save_image_as(src: String, target: String) -> Result<String, String> {
    let bytes = if let Some(path) = src.strip_prefix("local:") {
        std::fs::read(path).map_err(|e| format!("Couldn't read the picture: {e}"))?
    } else if src.starts_with("https://") || src.starts_with("http://") {
        let resp = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| e.to_string())?
            .get(&src)
            .send()
            .await
            .map_err(|e| format!("Couldn't download the picture: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("Couldn't download the picture (HTTP {})", resp.status().as_u16()));
        }
        let b = resp.bytes().await.map_err(|e| e.to_string())?;
        if b.len() > 30 * 1024 * 1024 {
            return Err("That picture is too large".into());
        }
        b.to_vec()
    } else {
        return Err("This playlist has no cover picture".into());
    };
    let ext = match image::guess_format(&bytes) {
        Ok(image::ImageFormat::Png) => "png",
        Ok(image::ImageFormat::Jpeg) => "jpg",
        Ok(image::ImageFormat::WebP) => "webp",
        Ok(image::ImageFormat::Gif) => "gif",
        Ok(image::ImageFormat::Bmp) => "bmp",
        _ => return Err("That isn't a picture Offbeat can save".into()),
    };
    let mut path = std::path::PathBuf::from(target);
    path.set_extension(ext);
    std::fs::write(&path, &bytes).map_err(|e| format!("Couldn't save: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}
