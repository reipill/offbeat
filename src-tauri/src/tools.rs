//! Locating and installing the external tools (yt-dlp, FFmpeg, Deno).

use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};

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

/// When running from an AppImage (Linux only): the path prefix of AppImage mount folders, e.g.
/// "/tmp/.mount_". Not just this run's APPDIR: after the updater replaces the AppImage and
/// restarts it, the variables still hold paths from the previous run's mount as well.
fn appimage_dir() -> Option<String> {
    if !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_none() {
        return None;
    }
    let dir = std::env::var("APPDIR").ok()?.trim_end_matches('/').to_string();
    if dir.len() <= 1 {
        return None;
    }
    Some(match dir.find("/.mount_") {
        Some(i) => dir[..i + "/.mount_".len()].to_string(),
        None => dir,
    })
}

/// The same, but it gives way to everything else, for work that runs while music plays.
pub fn quiet_command(app: &AppHandle, program: &PathBuf) -> tokio::process::Command {
    #[cfg(unix)]
    for nice in ["/usr/bin/nice", "/bin/nice"] {
        if std::path::Path::new(nice).exists() {
            let mut cmd = command(app, &PathBuf::from(nice));
            cmd.arg("-n").arg("15").arg(program);
            return cmd;
        }
    }
    #[allow(unused_mut)]
    let mut cmd = command(app, program);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000 | 0x0000_4000); // no window, below normal priority
    cmd
}

pub fn command(app: &AppHandle, program: &PathBuf) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    // Inside an AppImage, the bundle points LD_LIBRARY_PATH (and PYTHONPATH, GStreamer paths…)
    // at its own older libraries. System tools like /usr/bin/ffmpeg then crash on load, and
    // yt-dlp reports "ffmpeg not found". Give child processes the system's environment instead.
    let appdir = appimage_dir();
    if let Some(appdir) = &appdir {
        for (key, value) in std::env::vars_os() {
            if key == "PATH" {
                continue;
            }
            let Some(v) = value.to_str() else { continue };
            if !v.contains(appdir.as_str()) {
                continue;
            }
            let kept: Vec<&str> = v.split(':').filter(|e| !e.is_empty() && !e.starts_with(appdir.as_str())).collect();
            if kept.is_empty() {
                cmd.env_remove(&key);
            } else {
                cmd.env(&key, kept.join(":"));
            }
        }
    }
    // Make tools in our bin folder (e.g. deno, ffmpeg) visible to yt-dlp.
    if let Ok(dir) = bin_dir(app) {
        let mut paths = vec![dir];
        if let Some(existing) = std::env::var_os("PATH") {
            paths.extend(
                std::env::split_paths(&existing)
                    .filter(|p| appdir.as_ref().map_or(true, |a| !p.to_string_lossy().starts_with(a.as_str()))),
            );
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

// ------------------------------------------------------------------ automatic setup
//
// Everything is downloaded into the app's own bin folder (no admin rights, nothing system-wide):
//   yt-dlp  official standalone build           github.com/yt-dlp/yt-dlp
//   Deno    official release                    github.com/denoland/deno
//   FFmpeg  single-file static build (with MP3, AAC and Opus encoders)
//           github.com/eugeneware/ffmpeg-static
// Tools the user already has (system PATH, or a path in Settings) are used instead.

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SetupProgress {
    tool: String,
    received: u64,
    total: Option<u64>,
    /// "downloading", "unpacking", "done" or "error"
    stage: String,
    error: Option<String>,
}

fn emit(app: &AppHandle, tool: &str, received: u64, total: Option<u64>, stage: &str, error: Option<String>) {
    let _ = app.emit("tools-progress", SetupProgress { tool: tool.into(), received, total, stage: stage.into(), error });
}

async fn download(app: &AppHandle, tool: &str, url: &str) -> Result<Vec<u8>, String> {
    let mut resp = reqwest::Client::new()
        .get(url)
        .header("User-Agent", "Offbeat")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Download failed: {e}"))?;
    let total = resp.content_length();
    let mut buf = Vec::with_capacity(total.unwrap_or(0) as usize);
    let mut last = 0u64;
    while let Some(chunk) = resp.chunk().await.map_err(|e| format!("Download interrupted: {e}"))? {
        buf.extend_from_slice(&chunk);
        let got = buf.len() as u64;
        if got - last > 256 * 1024 {
            last = got;
            emit(app, tool, got, total, "downloading", None);
        }
    }
    emit(app, tool, buf.len() as u64, total, "unpacking", None);
    Ok(buf)
}

/// Writes an executable atomically (temp file, then rename) and makes it runnable.
fn install_exe(app: &AppHandle, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let target = bin_dir(app)?.join(exe_name(name));
    let tmp = target.with_extension("download");
    std::fs::write(&tmp, bytes).map_err(|e| format!("Couldn't save {name}: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    }
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&tmp, &target).map_err(|e| format!("Couldn't save {name}: {e}"))?;
    Ok(target)
}

fn arch() -> &'static str {
    std::env::consts::ARCH
}

fn ytdlp_asset() -> Result<&'static str, String> {
    Ok(match (std::env::consts::OS, arch()) {
        ("windows", _) => "yt-dlp.exe",
        ("macos", _) => "yt-dlp_macos",
        ("linux", "aarch64") => "yt-dlp_linux_aarch64",
        ("linux", _) => "yt-dlp_linux",
        (os, _) => return Err(format!("No yt-dlp download for {os}")),
    })
}

fn deno_target() -> Result<&'static str, String> {
    Ok(match (std::env::consts::OS, arch()) {
        ("windows", _) => "x86_64-pc-windows-msvc",
        ("macos", "aarch64") => "aarch64-apple-darwin",
        ("macos", _) => "x86_64-apple-darwin",
        ("linux", "aarch64") => "aarch64-unknown-linux-gnu",
        ("linux", _) => "x86_64-unknown-linux-gnu",
        (os, _) => return Err(format!("No Deno download for {os}")),
    })
}

fn ffmpeg_asset() -> Result<&'static str, String> {
    Ok(match (std::env::consts::OS, arch()) {
        ("windows", _) => "ffmpeg-win32-x64.gz",
        ("macos", "aarch64") => "ffmpeg-darwin-arm64.gz",
        ("macos", _) => "ffmpeg-darwin-x64.gz",
        ("linux", "aarch64") => "ffmpeg-linux-arm64.gz",
        ("linux", _) => "ffmpeg-linux-x64.gz",
        (os, _) => return Err(format!("No FFmpeg download for {os}")),
    })
}

async fn install(app: &AppHandle, tool: &str) -> Result<String, String> {
    let path = match tool {
        "yt-dlp" => {
            let url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{}", ytdlp_asset()?);
            let bytes = download(app, tool, &url).await?;
            install_exe(app, "yt-dlp", &bytes)?
        }
        "deno" => {
            let url = format!("https://github.com/denoland/deno/releases/latest/download/deno-{}.zip", deno_target()?);
            let bytes = download(app, tool, &url).await?;
            let exe = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
                let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("Couldn't open the Deno download: {e}"))?;
                let mut f = zip.by_name(&exe_name("deno")).map_err(|_| "The Deno download didn't contain deno".to_string())?;
                let mut out = Vec::new();
                std::io::Read::read_to_end(&mut f, &mut out).map_err(|e| e.to_string())?;
                Ok(out)
            })
            .await
            .map_err(|e| e.to_string())??;
            install_exe(app, "deno", &exe)?
        }
        "ffmpeg" => {
            let url = format!("https://github.com/eugeneware/ffmpeg-static/releases/download/b6.0/{}", ffmpeg_asset()?);
            let bytes = download(app, tool, &url).await?;
            let exe = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
                let mut out = Vec::new();
                std::io::Read::read_to_end(&mut flate2::read::GzDecoder::new(bytes.as_slice()), &mut out).map_err(|e| format!("Couldn't unpack FFmpeg: {e}"))?;
                Ok(out)
            })
            .await
            .map_err(|e| e.to_string())??;
            install_exe(app, "ffmpeg", &exe)?
        }
        other => return Err(format!("Unknown tool: {other}")),
    };
    let arg = if tool == "ffmpeg" { "-version" } else { "--version" };
    let version = version_of(app, &path, arg).await.ok_or_else(|| format!("{tool} was downloaded but won't run"))?;
    emit(app, tool, 0, None, "done", None);
    Ok(version)
}

/// Downloads one tool into the app's bin folder. Progress comes as "tools-progress" events.
#[tauri::command]
pub async fn install_tool(app: AppHandle, tool: String) -> Result<String, String> {
    let res = install(&app, &tool).await;
    if let Err(e) = &res {
        emit(&app, &tool, 0, None, "error", Some(e.clone()));
    }
    res
}

/// Kept for the Settings button: same as install_tool("yt-dlp").
#[tauri::command]
pub async fn install_ytdlp(app: AppHandle) -> Result<String, String> {
    install_tool(app, "yt-dlp".into()).await
}

/// Keeps the app's own yt-dlp current (YouTube changes often break old versions).
/// Runs at most every few days; does nothing for a yt-dlp the user installed themselves.
#[tauri::command]
pub async fn auto_update_ytdlp(app: AppHandle) -> Result<Option<String>, String> {
    let dir = bin_dir(&app)?;
    let exe = dir.join(exe_name("yt-dlp"));
    if !exe.is_file() {
        return Ok(None);
    }
    let marker = dir.join(".yt-dlp-checked");
    let recent = std::fs::metadata(&marker)
        .and_then(|m| m.modified())
        .map(|t| t.elapsed().map(|e| e.as_secs() < 3 * 86400).unwrap_or(false))
        .unwrap_or(false);
    if recent {
        return Ok(None);
    }
    let out = command(&app, &exe).arg("-U").output().await.map_err(|e| e.to_string())?;
    let _ = std::fs::write(&marker, b"");
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    Ok(text.lines().rev().find(|l| !l.trim().is_empty()).map(|l| l.trim().to_string()))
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
