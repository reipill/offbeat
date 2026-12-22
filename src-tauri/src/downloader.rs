//! Finding a track on YouTube and downloading its audio with yt-dlp.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchQuery {
    /// Free-text search; the app defaults to "Artist - Title".
    search: String,
    title: String,
    artists: Vec<String>,
    duration_ms: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchCandidate {
    video_id: String,
    title: String,
    channel: Option<String>,
    duration_sec: Option<f64>,
    thumbnail: Option<String>,
    score: f64,
}

const SUSPECT_WORDS: &[&str] = &[
    "live", "cover", "karaoke", "instrumental", "remix", "sped up", "slowed", "reverb", "8d",
    "nightcore", "reaction", "1 hour", "extended", "acoustic", "demo", "bass boosted",
];

fn normalize(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn score(q: &MatchQuery, title: &str, channel: &str, duration: Option<f64>) -> f64 {
    let mut s = 0.0;
    let cand_title = normalize(title);
    let cand_channel = normalize(channel);
    let want_title = normalize(&q.title);

    // Duration is the strongest signal that it's the same recording.
    if let (Some(want), Some(got)) = (q.duration_ms, duration) {
        let diff = (want as f64 / 1000.0 - got).abs();
        s -= diff.min(90.0);
        if diff <= 3.0 {
            s += 15.0;
        }
    }

    // How many words of the song title appear in the video title.
    let words: Vec<&str> = want_title.split(' ').filter(|w| !w.is_empty()).collect();
    if !words.is_empty() {
        let hits = words.iter().filter(|w| cand_title.split(' ').any(|c| c == **w)).count();
        s += 30.0 * hits as f64 / words.len() as f64;
    }

    if let Some(first) = q.artists.first() {
        let a = normalize(first);
        if !a.is_empty() && (cand_channel.contains(&a) || cand_title.contains(&a)) {
            s += 15.0;
        }
    }
    // Auto-generated "Artist - Topic" channels carry the official studio audio.
    if channel.to_lowercase().ends_with(" - topic") {
        s += 20.0;
    }
    if cand_title.contains("official audio") {
        s += 5.0;
    }
    for w in SUSPECT_WORDS {
        let padded = format!(" {cand_title} ");
        if padded.contains(&format!(" {w} ")) && !format!(" {want_title} ").contains(&format!(" {w} ")) {
            s -= 25.0;
        }
    }
    s
}

pub fn tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let err = lines.iter().rev().find(|l| l.contains("ERROR")).copied();
    err.or(lines.last().copied()).unwrap_or("yt-dlp failed").trim().to_string()
}

#[tauri::command]
pub async fn search_matches(
    app: AppHandle,
    query: MatchQuery,
    yt_dlp: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<MatchCandidate>, String> {
    let bin = crate::tools::resolve(&app, yt_dlp.as_deref(), "yt-dlp")
        .ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let n = limit.unwrap_or(8).clamp(1, 20);
    // A direct YouTube URL looks up that one video; anything else is a search.
    let target = if query.search.starts_with("https://") {
        query.search.clone()
    } else {
        format!("ytsearch{n}:{}", query.search)
    };
    let out = crate::tools::command(&app, &bin)
        .args(["--flat-playlist", "-J", "--no-warnings", "--no-playlist"])
        .arg(target)
        .output()
        .await
        .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    let json: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|e| format!("Unexpected yt-dlp output: {e}"))?;
    let entries: Vec<serde_json::Value> = match json["entries"].as_array() {
        Some(a) => a.clone(),
        None => vec![json.clone()],
    };
    let mut results: Vec<MatchCandidate> = entries
        .iter()
        .filter_map(|e| {
            let id = e["id"].as_str()?.to_string();
            let title = e["title"].as_str().unwrap_or_default().to_string();
            let channel = e["channel"].as_str().or(e["uploader"].as_str()).map(String::from);
            let duration = e["duration"].as_f64();
            let thumbnail = e["thumbnails"]
                .as_array()
                .and_then(|t| t.last())
                .and_then(|t| t["url"].as_str())
                .or(e["thumbnail"].as_str())
                .map(String::from);
            let sc = score(&query, &title, channel.as_deref().unwrap_or(""), duration);
            Some(MatchCandidate { video_id: id, title, channel, duration_sec: duration, thumbnail, score: sc })
        })
        .collect();
    results.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    Ok(results)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRequest {
    video_id: String,
    out_dir: String,
    file_stem: String,
    format: String,
    /// "best" or a bitrate in kbps ("128").
    quality: Option<String>,
    yt_dlp: Option<String>,
    ffmpeg: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadResult {
    path: String,
    video_title: Option<String>,
    album: Option<String>,
    year: Option<String>,
    thumbnail: Option<String>,
}

fn na(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty() && *s != "NA").map(String::from)
}

#[tauri::command]
pub async fn download_track(app: AppHandle, req: DownloadRequest) -> Result<DownloadResult, String> {
    let bin = crate::tools::resolve(&app, req.yt_dlp.as_deref(), "yt-dlp")
        .ok_or("yt-dlp isn't installed. Install it in Settings.")?;
    let ffmpeg = crate::tools::resolve(&app, req.ffmpeg.as_deref(), "ffmpeg")
        .ok_or("FFmpeg isn't installed. See Settings for how to install it.")?;
    let format = match req.format.as_str() {
        "mp3" | "opus" | "m4a" => req.format.as_str(),
        _ => "m4a",
    };
    if req.video_id.is_empty() || !req.video_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Invalid video id".into());
    }
    std::fs::create_dir_all(&req.out_dir).map_err(|e| format!("Couldn't create music folder: {e}"))?;
    let template = std::path::Path::new(&req.out_dir).join(format!("{}.%(ext)s", req.file_stem));

    // Smaller files: prefer a stream at or under the target bitrate, then convert to it.
    let kbps: Option<u32> = req.quality.as_deref().and_then(|q| q.parse().ok()).filter(|k| (32..=320).contains(k));
    let (selector, quality) = match kbps {
        Some(k) => (format!("bestaudio[abr<={k}]/bestaudio/best"), format!("{k}K")),
        None => ("bestaudio/best".to_string(), "0".to_string()),
    };
    let out = crate::tools::command(&app, &bin)
        .args(["-f", selector.as_str(), "-x", "--audio-format", format, "--audio-quality", quality.as_str()])
        .args(["--no-playlist", "--no-warnings", "--no-progress", "--force-overwrites", "--no-simulate"])
        .args(["--encoding", "utf-8"])
        .arg("--ffmpeg-location")
        .arg(&ffmpeg)
        .arg("-o")
        .arg(&template)
        .args(["--print", "after_move:%(filepath)s|||%(title)s|||%(album)s|||%(release_year)s|||%(thumbnail)s"])
        .arg(format!("https://www.youtube.com/watch?v={}", req.video_id))
        .output()
        .await
        .map_err(|e| format!("Couldn't run yt-dlp: {e}"))?;
    if !out.status.success() {
        return Err(tail(&out.stderr));
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let line = stdout.lines().rev().find(|l| l.contains("|||")).unwrap_or("");
    let parts: Vec<&str> = line.split("|||").collect();
    // Don't rely only on the printed path: find the file by the name we asked for.
    let path = locate_output(&req.out_dir, &req.file_stem, format, parts.first().copied())
        .ok_or_else(|| format!("Download finished but the file wasn't found in {}", req.out_dir))?;
    Ok(DownloadResult {
        path,
        video_title: na(parts.get(1).copied()),
        album: na(parts.get(2).copied()),
        year: na(parts.get(3).copied()),
        thumbnail: na(parts.get(4).copied()),
    })
}

/// The printed path if it exists, else <dir>/<stem>.<format>, else any file named <stem>.*
fn locate_output(dir: &str, stem: &str, format: &str, printed: Option<&str>) -> Option<String> {
    if let Some(p) = printed.map(str::trim).filter(|p| !p.is_empty()) {
        if std::path::Path::new(p).is_file() {
            return Some(p.to_string());
        }
    }
    let expected = std::path::Path::new(dir).join(format!("{stem}.{format}"));
    if expected.is_file() {
        return Some(expected.to_string_lossy().into_owned());
    }
    std::fs::read_dir(dir).ok()?.flatten().map(|e| e.path()).find(|p| {
        p.is_file()
            && p.file_stem().map(|s| s.to_string_lossy() == stem).unwrap_or(false)
            && !matches!(p.extension().and_then(|e| e.to_str()), Some("part" | "ytdl" | "webm" | "temp"))
    }).map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_official_audio_over_live() {
        let q = MatchQuery {
            search: String::new(),
            title: "Blinding Lights".into(),
            artists: vec!["The Weeknd".into()],
            duration_ms: Some(200_000),
        };
        let official = score(&q, "Blinding Lights", "The Weeknd - Topic", Some(201.0));
        let live = score(&q, "The Weeknd - Blinding Lights (Live at SoFi)", "Some Fan", Some(260.0));
        let cover = score(&q, "Blinding Lights cover", "Random", Some(200.0));
        assert!(official > live && official > cover);
    }

    #[test]
    fn finds_file_when_printed_path_is_garbled() {
        let dir = std::env::temp_dir().join("offbeat-locate-test");
        std::fs::create_dir_all(&dir).unwrap();
        let stem = "Beyoncé - CUFF IT [abc]";
        std::fs::write(dir.join(format!("{stem}.m4a")), b"x").unwrap();
        let d = dir.to_string_lossy();
        let found = locate_output(&d, stem, "m4a", Some("C:\\Music\\Beyonc? - CUFF IT [abc].m4a")).unwrap();
        assert!(found.ends_with("Beyoncé - CUFF IT [abc].m4a"));
        assert!(locate_output(&d, "missing", "m4a", None).is_none());
    }
}
