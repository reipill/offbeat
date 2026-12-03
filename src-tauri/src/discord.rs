//! Discord Rich Presence: shows "Listening to Offbeat" with the song, artist, album art and a
//! progress bar on the user's Discord profile. Talks to the Discord desktop app over local IPC;
//! does nothing (quietly) when Discord isn't running.

use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use std::sync::Mutex;

struct Conn {
    client_id: String,
    client: DiscordIpcClient,
}

static CONN: Mutex<Option<Conn>> = Mutex::new(None);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Presence {
    /// Song title (first line).
    details: String,
    /// Artist (second line).
    state: String,
    /// Album name, shown when hovering the picture.
    large_text: Option<String>,
    /// An https image URL, or the name of an image uploaded to the Discord application.
    large_image: Option<String>,
    /// Small badge: "play" / "pause" images uploaded to the Discord application, if any.
    small_image: Option<String>,
    small_text: Option<String>,
    /// Unix milliseconds; with both set Discord shows a progress bar.
    start: Option<i64>,
    end: Option<i64>,
}

fn connect(client_id: &str) -> Result<(), String> {
    let mut guard = CONN.lock().map_err(|e| e.to_string())?;
    if let Some(c) = guard.as_ref() {
        if c.client_id == client_id {
            return Ok(());
        }
    }
    if let Some(mut old) = guard.take() {
        let _ = old.client.close();
    }
    let mut client = DiscordIpcClient::new(client_id).map_err(|e| e.to_string())?;
    client.connect().map_err(|_| "Discord isn't running".to_string())?;
    *guard = Some(Conn { client_id: client_id.to_string(), client });
    Ok(())
}

fn apply(p: &Option<Presence>) -> Result<(), String> {
    let mut guard = CONN.lock().map_err(|e| e.to_string())?;
    let conn = guard.as_mut().ok_or("not connected")?;
    let res = match p {
        None => conn.client.clear_activity(),
        Some(p) => {
            let mut assets = activity::Assets::new();
            if let Some(img) = p.large_image.as_deref().filter(|s| !s.is_empty()) {
                assets = assets.large_image(img);
            }
            if let Some(t) = p.large_text.as_deref().filter(|s| s.chars().count() >= 2) {
                assets = assets.large_text(t);
            }
            if let Some(img) = p.small_image.as_deref().filter(|s| !s.is_empty()) {
                assets = assets.small_image(img);
            }
            if let Some(t) = p.small_text.as_deref().filter(|s| s.chars().count() >= 2) {
                assets = assets.small_text(t);
            }
            // Discord needs at least 2 characters in these fields.
            let details = pad(&p.details);
            let state = pad(&p.state);
            let mut act = activity::Activity::new()
                .activity_type(activity::ActivityType::Listening)
                .details(&details)
                .state(&state)
                .assets(assets);
            if let (Some(start), Some(end)) = (p.start, p.end) {
                act = act.timestamps(activity::Timestamps::new().start(start).end(end));
            }
            conn.client.set_activity(act)
        }
    };
    res.map_err(|e| e.to_string())
}

fn pad(s: &str) -> String {
    let t: String = s.chars().take(120).collect();
    if t.chars().count() < 2 { format!("{t}  ") } else { t }
}

/// Sets (or clears, with presence = null) the Rich Presence. Returns false when Discord isn't running.
#[tauri::command]
pub async fn discord_presence(client_id: String, presence: Option<Presence>) -> Result<bool, String> {
    if client_id.trim().is_empty() || !client_id.trim().chars().all(|c| c.is_ascii_digit()) {
        return Ok(false);
    }
    tauri::async_runtime::spawn_blocking(move || {
        if connect(client_id.trim()).is_err() {
            return Ok(false);
        }
        if apply(&presence).is_ok() {
            return Ok(true);
        }
        // The connection dropped (Discord restarted): reconnect once and try again.
        if let Ok(mut g) = CONN.lock() {
            *g = None;
        }
        if connect(client_id.trim()).is_err() {
            return Ok(false);
        }
        Ok(apply(&presence).is_ok())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Disconnects from Discord (when the user turns the feature off).
#[tauri::command]
pub fn discord_disconnect() {
    if let Ok(mut g) = CONN.lock() {
        if let Some(mut c) = g.take() {
            let _ = c.client.clear_activity();
            let _ = c.client.close();
        }
    }
}
