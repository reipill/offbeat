//! Locating and installing the external tools (yt-dlp, FFmpeg, Deno).

use serde::Serialize;
use std::path::PathBuf;
use tauri::AppHandle;

pub fn bin_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::data_dir(app)?.join("bin");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn exe_name(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

/// Explicit path from settings → app's own bin folder → system PATH.
pub fn resolve(app: &AppHandle, explicit: Option<&str>, name: &str) -> Option<PathBuf> {
    if let Some(p) = explicit.map(str::trim).filter(|p| !p.is_empty()) {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(dir) = bin_dir(app) {
        let p = dir.join(exe_name(name));
        if p.is_file() {
            return Some(p);
        }
    }
    which::which(name).ok()
}

pub fn command(app: &AppHandle, program: &PathBuf) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    // Make tools in our bin folder (e.g. deno, ffmpeg) visible to yt-dlp.
    if let Ok(dir) = bin_dir(app) {
        let mut paths = vec![dir];
        if let Some(existing) = std::env::var_os("PATH") {
            paths.extend(std::env::split_paths(&existing));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
    }
    // yt-dlp is Python: without this, Windows pipes use the legacy code page and
    // non-ASCII file names (accents, CJK, emoji) come back garbled.
    cmd.env("PYTHONIOENCODING", "utf-8");
    cmd.env("PYTHONUTF8", "1");
    cmd.kill_on_drop(true);
    #[cfg(windows)]
    {
        // CREATE_NO_WINDOW: don't flash a console window for each download.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

async fn version_of(app: &AppHandle, path: &PathBuf, arg: &str) -> Option<String> {
    let out = command(app, path).arg(arg).output().await.ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    text.lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInfo {
    path: Option<String>,
    version: Option<String>,
    managed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsStatus {
    yt_dlp: ToolInfo,
    ffmpeg: ToolInfo,
    deno: ToolInfo,
}

async fn info(app: &AppHandle, explicit: Option<&str>, name: &str, arg: &str) -> ToolInfo {
    let path = resolve(app, explicit, name);
    let version = match &path {
        Some(p) => version_of(app, p, arg).await,
        None => None,
    };
    let managed = match (&path, bin_dir(app)) {
        (Some(p), Ok(dir)) => p.starts_with(dir),
        _ => false,
    };
    ToolInfo { path: path.map(|p| p.to_string_lossy().into_owned()), version, managed }
}

#[tauri::command]
pub async fn tools_status(
    app: AppHandle,
    yt_dlp: Option<String>,
    ffmpeg: Option<String>,
) -> Result<ToolsStatus, String> {
    Ok(ToolsStatus {
        yt_dlp: info(&app, yt_dlp.as_deref(), "yt-dlp", "--version").await,
        ffmpeg: info(&app, ffmpeg.as_deref(), "ffmpeg", "-version").await,
        deno: info(&app, None, "deno", "--version").await,
    })
}

/// Downloads the official standalone yt-dlp build into the app's bin folder.
#[tauri::command]
pub async fn install_ytdlp(app: AppHandle) -> Result<String, String> {
    let asset = match std::env::consts::OS {
        "windows" => "yt-dlp.exe",
        "macos" => "yt-dlp_macos",
        _ => "yt-dlp_linux",
    };
    let url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset}");
    let bytes = reqwest::Client::new()
        .get(&url)
        .header("User-Agent", "Offbeat")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;
    let target = bin_dir(&app)?.join(exe_name("yt-dlp"));
    std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    version_of(&app, &target, "--version")
        .await
        .ok_or_else(|| "yt-dlp was downloaded but won't run".to_string())
}

#[tauri::command]
pub async fn update_ytdlp(app: AppHandle, yt_dlp: Option<String>) -> Result<String, String> {
    let path = resolve(&app, yt_dlp.as_deref(), "yt-dlp").ok_or("yt-dlp not found")?;
    let out = command(&app, &path).arg("-U").output().await.map_err(|e| e.to_string())?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    Ok(text.trim().lines().last().unwrap_or("Done").to_string())
}
