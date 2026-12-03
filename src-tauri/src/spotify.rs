//! Spotify access, two ways:
//!  1. Public links: read the playlist/album embed page (no login needed).
//!  2. Web API: Authorization Code + PKCE login with a loopback redirect.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rand::{distributions::Alphanumeric, Rng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub const REDIRECT_PORT: u16 = 43821;
pub const REDIRECT_URI: &str = "http://127.0.0.1:43821/callback";
const SCOPES: &str = "playlist-read-private playlist-read-collaborative";
const AUTH_FILE: &str = "spotify-auth";
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .expect("http client")
}

// ---------------------------------------------------------------- links

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrapeResult {
    kind: String,
    id: String,
    canonical_url: String,
    next_data: String,
}

/// Accepts open.spotify.com URLs (with or without intl-xx / embed / ?si=) and spotify: URIs.
fn parse_spotify_url(input: &str) -> Result<(String, String), String> {
    let input = input.trim();
    let bad = || "That doesn't look like a Spotify playlist, album or track link.".to_string();
    let kind_ok = |k: &str| k == "playlist" || k == "album" || k == "track";
    let valid_id = |id: &str| id.len() >= 10 && id.chars().all(|c| c.is_ascii_alphanumeric());

    if let Some(rest) = input.strip_prefix("spotify:") {
        let parts: Vec<&str> = rest.split(':').collect();
        if parts.len() >= 2 && kind_ok(parts[0]) && valid_id(parts[1]) {
            return Ok((parts[0].into(), parts[1].into()));
        }
        return Err(bad());
    }
    let url = url::Url::parse(input).map_err(|_| bad())?;
    if url.host_str() != Some("open.spotify.com") {
        return Err(bad());
    }
    let segs: Vec<&str> = url
        .path_segments()
        .map(|s| s.filter(|p| !p.is_empty() && !p.starts_with("intl-") && *p != "embed").collect())
        .unwrap_or_default();
    match segs.as_slice() {
        [kind, id, ..] if kind_ok(kind) && valid_id(id) => {
            Ok((kind.to_string(), id.to_string()))
        }
        _ => Err(bad()),
    }
}

#[tauri::command]
pub async fn scrape_spotify_link(url: String) -> Result<ScrapeResult, String> {
    let (kind, id) = parse_spotify_url(&url)?;
    let embed = format!("https://open.spotify.com/embed/{kind}/{id}");
    let resp = client()
        .get(&embed)
        .header("User-Agent", BROWSER_UA)
        .header("Accept-Language", "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|e| format!("Couldn't reach Spotify: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Err("Spotify says that link doesn't exist (or it's private).".into());
    }
    let html = resp.error_for_status().map_err(|e| e.to_string())?.text().await.map_err(|e| e.to_string())?;

    let marker = r#"<script id="__NEXT_DATA__" type="application/json">"#;
    let start = html
        .find(marker)
        .map(|i| i + marker.len())
        .ok_or("Couldn't read the playlist page. Spotify may have changed its format.")?;
    let end = html[start..].find("</script>").map(|i| start + i).ok_or("Unexpected page format")?;
    Ok(ScrapeResult {
        canonical_url: format!("https://open.spotify.com/{kind}/{id}"),
        kind,
        id,
        next_data: html[start..end].to_string(),
    })
}

// ---------------------------------------------------------------- API auth

#[derive(Serialize, Deserialize, Clone)]
struct Tokens {
    client_id: String,
    access_token: String,
    refresh_token: Option<String>,
    expires_at: i64,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: i64,
}

#[derive(Default)]
pub struct AuthState {
    lock: tokio::sync::Mutex<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthStatus {
    connected: bool,
    client_id: Option<String>,
    redirect_uri: String,
}

fn load_tokens(app: &AppHandle) -> Option<Tokens> {
    crate::storage::read_json_file(app, AUTH_FILE)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn save_tokens(app: &AppHandle, t: &Tokens) -> Result<(), String> {
    let s = serde_json::to_string(t).map_err(|e| e.to_string())?;
    crate::storage::write_json_file(app, AUTH_FILE, &s)
}

fn random_string(len: usize) -> String {
    rand::thread_rng().sample_iter(&Alphanumeric).take(len).map(char::from).collect()
}

const PAGE_OK: &str = "<html><body style=\"font-family:sans-serif;background:#121212;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh\"><div><h2>Connected to Offbeat</h2><p>You can close this tab and go back to the app.</p></div></body></html>";

async fn respond(sock: &mut tokio::net::TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = sock.write_all(resp.as_bytes()).await;
    let _ = sock.shutdown().await;
}

async fn wait_for_code(listener: tokio::net::TcpListener, state: &str) -> Result<String, String> {
    loop {
        let (mut sock, _) = listener.accept().await.map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 8192];
        let n = sock.read(&mut buf).await.unwrap_or(0);
        let req = String::from_utf8_lossy(&buf[..n]);
        let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("");
        if !path.starts_with("/callback") {
            respond(&mut sock, "404 Not Found", "Not found").await;
            continue;
        }
        let url = url::Url::parse(&format!("http://127.0.0.1{path}")).map_err(|e| e.to_string())?;
        let get = |k: &str| url.query_pairs().find(|(key, _)| key == k).map(|(_, v)| v.into_owned());
        if let Some(err) = get("error") {
            respond(&mut sock, "200 OK", "<p>Login was cancelled. You can close this tab.</p>").await;
            return Err(format!("Spotify login failed: {err}"));
        }
        if get("state").as_deref() != Some(state) {
            respond(&mut sock, "400 Bad Request", "State mismatch").await;
            return Err("Login response didn't match (state mismatch). Try again.".into());
        }
        let code = get("code").ok_or("No code in Spotify's response")?;
        respond(&mut sock, "200 OK", PAGE_OK).await;
        return Ok(code);
    }
}

#[tauri::command]
pub async fn spotify_auth_start(app: AppHandle, client_id: String) -> Result<AuthStatus, String> {
    let client_id = client_id.trim().to_string();
    if client_id.is_empty() {
        return Err("Enter your Spotify Client ID first.".into());
    }
    let verifier = random_string(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_string(16);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", REDIRECT_PORT))
        .await
        .map_err(|e| format!("Couldn't open port {REDIRECT_PORT} for the login callback: {e}"))?;

    let auth_url = url::Url::parse_with_params(
        "https://accounts.spotify.com/authorize",
        &[
            ("client_id", client_id.as_str()),
            ("response_type", "code"),
            ("redirect_uri", REDIRECT_URI),
            ("code_challenge_method", "S256"),
            ("code_challenge", challenge.as_str()),
            ("scope", SCOPES),
            ("state", state.as_str()),
        ],
    )
    .map_err(|e| e.to_string())?;
    app.opener()
        .open_url(auth_url.as_str(), None::<&str>)
        .map_err(|e| format!("Couldn't open the browser: {e}"))?;

    let code = tokio::time::timeout(Duration::from_secs(300), wait_for_code(listener, &state))
        .await
        .map_err(|_| "Login timed out after 5 minutes.".to_string())??;

    let resp = client()
        .post("https://accounts.spotify.com/api/token")
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code.as_str()),
            ("redirect_uri", REDIRECT_URI),
            ("client_id", client_id.as_str()),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Token exchange failed: {body}"));
    }
    let t: TokenResponse = resp.json().await.map_err(|e| e.to_string())?;
    save_tokens(
        &app,
        &Tokens {
            client_id: client_id.clone(),
            access_token: t.access_token,
            refresh_token: t.refresh_token,
            expires_at: now() + t.expires_in,
        },
    )?;
    Ok(AuthStatus { connected: true, client_id: Some(client_id), redirect_uri: REDIRECT_URI.into() })
}

#[tauri::command]
pub fn spotify_auth_status(app: AppHandle) -> AuthStatus {
    let t = load_tokens(&app);
    AuthStatus {
        connected: t.is_some(),
        client_id: t.map(|t| t.client_id),
        redirect_uri: REDIRECT_URI.into(),
    }
}

#[tauri::command]
pub fn spotify_logout(app: AppHandle) -> Result<(), String> {
    crate::storage::remove_json_file(&app, AUTH_FILE)
}

async fn access_token(app: &AppHandle, auth: &AuthState, force_refresh: bool) -> Result<String, String> {
    let _guard = auth.lock.lock().await;
    let mut t = load_tokens(app).ok_or("Not connected to Spotify. Connect in Settings.")?;
    if !force_refresh && now() < t.expires_at - 60 {
        return Ok(t.access_token);
    }
    let refresh = t.refresh_token.clone().ok_or("Spotify login expired. Reconnect in Settings.")?;
    let resp = client()
        .post("https://accounts.spotify.com/api/token")
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh.as_str()),
            ("client_id", t.client_id.as_str()),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if resp.status().as_u16() == 400 {
        let _ = crate::storage::remove_json_file(app, AUTH_FILE);
        return Err("Spotify login expired. Reconnect in Settings.".into());
    }
    let r: TokenResponse = resp.error_for_status().map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    t.access_token = r.access_token;
    if r.refresh_token.is_some() {
        t.refresh_token = r.refresh_token;
    }
    t.expires_at = now() + r.expires_in;
    save_tokens(app, &t)?;
    Ok(t.access_token)
}

/// Authenticated GET against api.spotify.com. Accepts "/v1/..." paths or full `next` URLs.
#[tauri::command]
pub async fn spotify_api_get(
    app: AppHandle,
    auth: State<'_, AuthState>,
    url: String,
) -> Result<serde_json::Value, String> {
    let full = if url.starts_with("https://api.spotify.com/") {
        url
    } else if url.starts_with("/v1/") {
        format!("https://api.spotify.com{url}")
    } else {
        return Err("Invalid Spotify API path".into());
    };
    let mut refreshed = false;
    for _ in 0..5 {
        let token = access_token(&app, &auth, false).await?;
        let resp = client().get(&full).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
        let status = resp.status().as_u16();
        match status {
            200..=299 => return resp.json().await.map_err(|e| e.to_string()),
            401 if !refreshed => {
                refreshed = true;
                access_token(&app, &auth, true).await?;
            }
            429 => {
                let wait = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(2)
                    .min(30);
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            _ => {
                let body = resp.text().await.unwrap_or_default();
                return Err(format!("Spotify API error {status}: {body}"));
            }
        }
    }
    Err("Spotify API: too many retries".into())
}

#[cfg(test)]
mod tests {
    use super::parse_spotify_url;

    #[test]
    fn parses_links() {
        let id = "37i9dQZF1DXcBWIGoYBM5M";
        for u in [
            format!("https://open.spotify.com/playlist/{id}?si=abc"),
            format!("https://open.spotify.com/intl-de/playlist/{id}"),
            format!("https://open.spotify.com/embed/playlist/{id}"),
            format!("spotify:playlist:{id}"),
        ] {
            assert_eq!(parse_spotify_url(&u).unwrap(), ("playlist".into(), id.into()));
        }
        assert!(parse_spotify_url("https://example.com/playlist/x").is_err());
        assert_eq!(parse_spotify_url(&format!("https://open.spotify.com/track/{id}")).unwrap().0, "track");
        assert!(parse_spotify_url(&format!("https://open.spotify.com/artist/{id}")).is_err());
    }
}
