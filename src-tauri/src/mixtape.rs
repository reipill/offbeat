//! Mixtape videos. The app draws the pictures (a short intro, and a couple of seconds of turning
//! reels per song); this turns them into a video with FFmpeg.
//!
//! Each part is encoded once and repeated without re-encoding, so an hour-long tape takes about
//! as long to make as a short clip.

use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

pub const FPS: u32 = 30;
const MAX_FRAME: usize = 8 * 1024 * 1024;
const MAX_PARTS: u32 = 400;
const MAX_FRAMES: u32 = 2000;

static CANCEL: AtomicBool = AtomicBool::new(false);

fn work_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::data_dir(app)?.join("mixtape-tmp"))
}

/// Starts a new video (and clears anything left from an earlier one).
#[tauri::command]
pub fn mixtape_begin(app: AppHandle) -> Result<(), String> {
    CANCEL.store(false, Ordering::SeqCst);
    let dir = work_dir(&app)?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("frames")).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mixtape_cancel(app: AppHandle) {
    CANCEL.store(true, Ordering::SeqCst);
    if let Ok(dir) = work_dir(&app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Bytes sent as a raw body (or, where the web view can't do that, as a JSON list of numbers).
pub fn body_bytes(body: &tauri::ipc::InvokeBody) -> Result<Vec<u8>, String> {
    match body {
        tauri::ipc::InvokeBody::Raw(b) => Ok(b.clone()),
        tauri::ipc::InvokeBody::Json(v) => serde_json::from_value(v.clone()).map_err(|_| "Expected raw bytes".into()),
    }
}

/// One picture (JPEG) of the part being drawn. Its number is in the "index" header.
#[tauri::command]
pub fn mixtape_frame(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let index: u32 = request
        .headers()
        .get("index")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .filter(|i| *i < MAX_FRAMES)
        .ok_or("Bad frame number")?;
    let bytes = body_bytes(request.body())?;
    if bytes.len() > MAX_FRAME || !bytes.starts_with(&[0xFF, 0xD8]) {
        return Err("Bad frame".into());
    }
    std::fs::write(work_dir(&app)?.join("frames").join(format!("{index:05}.jpg")), bytes).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Part {
    index: u32,
    /// Pictures shown once at the start of the part.
    lead: u32,
    /// Pictures after those, shown over and over.
    loop_len: u32,
    /// Length of the whole part, in pictures.
    total: u32,
    ffmpeg: Option<String>,
}

/// How a part is put together: the lead, whole loops, and the start of one more loop.
fn plan(lead: u32, loop_len: u32, total: u32) -> (u32, u32, u32) {
    let lead = lead.min(total);
    if loop_len == 0 {
        return (lead, 0, 0);
    }
    let rest = total - lead;
    (lead, rest / loop_len, rest % loop_len)
}

async fn run(app: &AppHandle, ffmpeg: &PathBuf, args: Vec<std::ffi::OsString>) -> Result<(), String> {
    let mut cmd = crate::tools::command(app, ffmpeg);
    cmd.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]).args(args);
    cmd.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::piped());
    let child = cmd.spawn().map_err(|e| format!("Couldn't run FFmpeg: {e}"))?;
    let out = child.wait_with_output();
    tokio::pin!(out);
    loop {
        tokio::select! {
            r = &mut out => {
                let r = r.map_err(|e| e.to_string())?;
                if r.status.success() {
                    return Ok(());
                }
                let text = String::from_utf8_lossy(&r.stderr);
                return Err(text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("FFmpeg failed").trim().to_string());
            }
            // Dropping the process stops it (kill_on_drop).
            _ = tokio::time::sleep(std::time::Duration::from_millis(200)) => if CANCEL.load(Ordering::SeqCst) {
                return Err("cancelled".into());
            }
        }
    }
}

async fn encode(app: &AppHandle, ffmpeg: &PathBuf, frames: &Path, start: u32, count: u32, out: &Path) -> Result<(), String> {
    let args = |codec: &[&str]| -> Vec<std::ffi::OsString> {
        let mut a: Vec<std::ffi::OsString> = ["-framerate", &FPS.to_string(), "-start_number", &start.to_string(), "-i"].iter().map(Into::into).collect();
        a.push(frames.join("%05d.jpg").into());
        a.extend(["-frames:v", &count.to_string()].iter().map(Into::into));
        a.extend(codec.iter().map(Into::into));
        a.extend(["-pix_fmt", "yuv420p", "-bf", "0", "-video_track_timescale", "30000", "-an"].iter().map(Into::into));
        a.push(out.into());
        a
    };
    match run(app, ffmpeg, args(&["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "240"])).await {
        Err(e) if e.to_lowercase().contains("encoder") => run(app, ffmpeg, args(&["-c:v", "mpeg4", "-q:v", "3"])).await,
        r => r,
    }
}

fn find_ffmpeg(app: &AppHandle, explicit: Option<&str>) -> Result<PathBuf, String> {
    crate::tools::resolve(app, explicit, "ffmpeg").ok_or_else(|| "Making a video needs FFmpeg. See Settings for how to install it.".into())
}

/// Encodes the pictures sent since the last part, then deletes them.
#[tauri::command]
pub async fn mixtape_part(app: AppHandle, part: Part) -> Result<(), String> {
    if part.index >= MAX_PARTS || part.lead + part.loop_len > MAX_FRAMES || part.total == 0 {
        return Err("Bad part".into());
    }
    let ffmpeg = find_ffmpeg(&app, part.ffmpeg.as_deref())?;
    let dir = work_dir(&app)?;
    let frames = dir.join("frames");
    let (lead, loops, tail) = plan(part.lead, part.loop_len, part.total);
    let mut list = String::new();
    for (name, start, count, times) in [("a", 0, lead, 1), ("b", part.lead, part.loop_len, loops), ("c", part.lead, tail, 1)] {
        if count == 0 || times == 0 {
            continue;
        }
        let file = format!("p{:04}{name}.mp4", part.index);
        encode(&app, &ffmpeg, &frames, start, count, &dir.join(&file)).await?;
        for _ in 0..times {
            list.push_str(&format!("file '{file}'\n"));
        }
    }
    std::fs::write(dir.join(format!("p{:04}.txt", part.index)), list).map_err(|e| e.to_string())?;
    let _ = std::fs::remove_dir_all(&frames);
    std::fs::create_dir_all(&frames).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct Clip {
    /// None: silence.
    path: Option<String>,
    /// Where in the song to start, seconds.
    start: f64,
    seconds: f64,
}

/// The sound: every clip cut to its exact length, with short fades, one after another.
fn audio_filter(clips: &[Clip]) -> String {
    let mut f = String::new();
    for (i, c) in clips.iter().enumerate() {
        let s = c.seconds;
        let fade = (s / 4.0).min(0.6);
        if c.path.is_some() {
            f.push_str(&format!(
                "[{i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=0:{s:.6},asetpts=N/SR/TB,afade=t=in:d={fade:.3},afade=t=out:st={:.3}:d={fade:.3}[s{i}];",
                s - fade
            ));
        } else {
            f.push_str(&format!("[{i}:a:0]atrim=0:{s:.6},asetpts=N/SR/TB,aformat=sample_fmts=fltp:channel_layouts=stereo[s{i}];"));
        }
    }
    for i in 0..clips.len() {
        f.push_str(&format!("[s{i}]"));
    }
    f.push_str(&format!("concat=n={}:v=0:a=1[out]", clips.len()));
    f
}

/// Joins the parts, adds the sound, and saves the video to the Downloads folder.
#[tauri::command]
pub async fn mixtape_finish(app: AppHandle, name: String, parts: u32, clips: Vec<Clip>, ffmpeg: Option<String>) -> Result<String, String> {
    let ffmpeg = find_ffmpeg(&app, ffmpeg.as_deref())?;
    let dir = work_dir(&app)?;
    let result = finish(&app, &ffmpeg, &dir, &name, parts, &clips).await;
    let _ = std::fs::remove_dir_all(&dir);
    result
}

async fn finish(app: &AppHandle, ffmpeg: &PathBuf, dir: &Path, name: &str, parts: u32, clips: &[Clip]) -> Result<String, String> {
    if clips.is_empty() || parts == 0 || parts > MAX_PARTS || clips.iter().any(|c| !c.seconds.is_finite() || c.seconds <= 0.0 || !c.start.is_finite()) {
        return Err("Nothing to make a video of".into());
    }
    let mut list = String::new();
    for i in 0..parts {
        list.push_str(&std::fs::read_to_string(dir.join(format!("p{i:04}.txt"))).map_err(|_| "A part of the video is missing")?);
    }
    std::fs::write(dir.join("list.txt"), list).map_err(|e| e.to_string())?;
    // The filter goes in a file: with many songs it could be too long for a command line.
    std::fs::write(dir.join("audio.txt"), audio_filter(clips)).map_err(|e| e.to_string())?;

    let mut a: Vec<std::ffi::OsString> = Vec::new();
    for c in clips {
        match &c.path {
            Some(p) => {
                a.extend(["-ss", &format!("{:.3}", c.start.max(0.0)), "-t", &format!("{:.3}", c.seconds + 0.5), "-i"].iter().map(Into::into));
                a.push(p.into());
            }
            None => a.extend(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"].iter().map(Into::into)),
        }
    }
    a.push("-filter_complex_script".into());
    a.push(dir.join("audio.txt").into());
    a.extend(["-map", "[out]", "-c:a", "aac", "-b:a", "192k"].iter().map(Into::into));
    let sound = dir.join("sound.m4a");
    a.push(sound.clone().into());
    let with_new_option = {
        // FFmpeg 7.1 renamed the option and 8 dropped the old name.
        let mut b = a.clone();
        let i = b.iter().position(|x| x == "-filter_complex_script").unwrap();
        b[i] = "-/filter_complex".into();
        b
    };
    if let Err(e) = run(app, ffmpeg, a).await {
        if e == "cancelled" {
            return Err(e);
        }
        run(app, ffmpeg, with_new_option).await.map_err(|_| e)?;
    }

    let downloads = app
        .path()
        .download_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Downloads")))
        .map_err(|e| format!("Couldn't find the Downloads folder: {e}"))?;
    std::fs::create_dir_all(&downloads).map_err(|e| e.to_string())?;
    let target = crate::share::unique_path(&downloads, &crate::share::safe_name(name, 120), "mp4");
    let out = dir.join("video.mp4");
    let mut v: Vec<std::ffi::OsString> = ["-f", "concat", "-safe", "0", "-i"].iter().map(Into::into).collect();
    v.push(dir.join("list.txt").into());
    v.push("-i".into());
    v.push(sound.into());
    v.extend(["-map", "0:v:0", "-map", "1:a:0", "-c", "copy", "-movflags", "+faststart"].iter().map(Into::into));
    v.push(out.clone().into());
    run(app, ffmpeg, v).await?;
    std::fs::copy(&out, &target).map_err(|e| format!("Couldn't save the video: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_add_up() {
        for (lead, loop_len, total) in [(16, 48, 288), (16, 48, 5000), (120, 0, 120), (16, 48, 10), (16, 48, 64)] {
            let (a, n, c) = plan(lead, loop_len, total);
            assert_eq!(a + n * loop_len + c, total, "{lead} {loop_len} {total}");
            assert!(c < loop_len.max(1));
        }
    }

    #[test]
    fn sound_filter_joins_every_clip() {
        let f = audio_filter(&[Clip { path: None, start: 0.0, seconds: 5.0 }, Clip { path: Some("x.mp3".into()), start: 30.0, seconds: 12.0 }]);
        assert!(f.ends_with("[s0][s1]concat=n=2:v=0:a=1[out]"));
        assert!(f.contains("atrim=0:12.000000"));
    }
}
