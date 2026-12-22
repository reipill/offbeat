//! Songs for the player on Linux, over a connection that only this app can use.
//!
//! WebKitGTK reads about the first 2 MB of a song from a blob URL and fetches the rest as it plays;
//! that second part can fail, so a song stopped or jumped ahead around a minute in. Many versions
//! can't play from Tauri's asset protocol at all. Plain HTTP is the path they handle well, so this
//! serves songs on 127.0.0.1, at an address with a secret that changes every start.
use std::io::SeekFrom;
use std::sync::OnceLock;

use rand::RngCore;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

static BASE: OnceLock<String> = OnceLock::new();

/// Where songs are served, or None if that isn't running (the player then uses another way).
#[tauri::command]
pub fn media_base() -> Option<String> {
    BASE.get().cloned()
}

/// Starts serving. Called once, on Linux.
pub fn start() -> std::io::Result<()> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let mut key = [0u8; 24];
    rand::thread_rng().fill_bytes(&mut key);
    let secret = hex::encode(key);
    let _ = BASE.set(format!("http://127.0.0.1:{port}/{secret}"));
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::from_std(listener) else { return };
        loop {
            match listener.accept().await {
                Ok((s, _)) => {
                    let secret = secret.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = serve(s, &secret).await;
                    });
                }
                Err(_) => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
            }
        }
    });
    Ok(())
}

fn mime(ext: &str) -> &'static str {
    match ext {
        "mp3" => "audio/mpeg",
        "opus" | "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "webm" => "audio/webm",
        "aac" => "audio/aac",
        "aif" | "aiff" => "audio/aiff",
        _ => "audio/mp4",
    }
}

/// The bytes asked for by a Range header, as first and last. None if it can't be met.
fn range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (a, b) = value.trim().strip_prefix("bytes=")?.split(',').next()?.split_once('-')?;
    let (a, b) = (a.trim(), b.trim());
    let last = size.checked_sub(1)?;
    let r = if a.is_empty() {
        (size.saturating_sub(b.parse().ok()?), last)
    } else {
        (a.parse().ok()?, if b.is_empty() { last } else { b.parse::<u64>().ok()?.min(last) })
    };
    (r.0 <= r.1).then_some(r)
}

/// The song asked for, if the address has the secret and it's an audio file.
fn wanted(target: &str, secret: &str) -> Option<std::path::PathBuf> {
    let query = target.strip_prefix('/')?.strip_prefix(secret)?.strip_prefix('?')?;
    let path = url::form_urlencoded::parse(query.as_bytes()).find(|(k, _)| k == "p")?.1.into_owned();
    let path = std::path::PathBuf::from(path);
    let ext = path.extension()?.to_str()?.to_lowercase();
    crate::extra::AUDIO_EXT.contains(&ext.as_str()).then_some(path)
}

async fn serve(mut s: TcpStream, secret: &str) -> std::io::Result<()> {
    // One request after another on the same connection.
    let mut buf: Vec<u8> = Vec::new();
    loop {
        let end = loop {
            if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break i + 4;
            }
            if buf.len() > 32 * 1024 {
                return Ok(());
            }
            let mut part = [0u8; 4096];
            let n = s.read(&mut part).await?;
            if n == 0 {
                return Ok(());
            }
            buf.extend_from_slice(&part[..n]);
        };
        let head = String::from_utf8_lossy(&buf[..end]).into_owned();
        buf.drain(..end);
        let mut lines = head.split("\r\n");
        let mut first = lines.next().unwrap_or("").split(' ');
        let (method, target) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
        let asked = lines.filter_map(|l| l.split_once(':')).find(|(k, _)| k.eq_ignore_ascii_case("range")).map(|(_, v)| v.to_string());

        let path = if method == "GET" || method == "HEAD" { wanted(target, secret) } else { None };
        let file = match &path {
            Some(p) => tokio::fs::File::open(p).await.ok(),
            None => None,
        };
        let Some(mut file) = file else {
            s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\n\r\n").await?;
            continue;
        };
        let size = file.metadata().await?.len();
        let part = match &asked {
            Some(v) => match range(v, size) {
                Some(r) => Some(r),
                None => {
                    s.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\n\r\n").as_bytes()).await?;
                    continue;
                }
            },
            None => None,
        };
        let (from, len) = part.map_or((0, size), |(a, b)| (a, b - a + 1));
        let ext = path.as_ref().and_then(|p| p.extension()).and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        let mut out = format!(
            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {len}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\n",
            if part.is_some() { "206 Partial Content" } else { "200 OK" },
            mime(&ext),
        );
        if let Some((a, b)) = part {
            out.push_str(&format!("Content-Range: bytes {a}-{b}/{size}\r\n"));
        }
        out.push_str("\r\n");
        s.write_all(out.as_bytes()).await?;
        if method == "HEAD" {
            continue;
        }
        file.seek(SeekFrom::Start(from)).await?;
        let sent = tokio::io::copy(&mut file.take(len), &mut s).await?;
        if sent < len {
            return Ok(()); // the file got shorter meanwhile
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        assert_eq!(range("bytes=0-", 100), Some((0, 99)));
        assert_eq!(range("bytes=10-19", 100), Some((10, 19)));
        assert_eq!(range("bytes=90-500", 100), Some((90, 99)));
        assert_eq!(range("bytes=-10", 100), Some((90, 99)));
        assert_eq!(range("bytes=100-", 100), None);
        assert_eq!(range("bytes=0-", 0), None);
        assert_eq!(range("bytes=x-", 100), None);
    }

    #[test]
    fn only_songs_with_the_secret() {
        assert_eq!(wanted("/abc?p=%2Fm%2Fa%20b.mp3", "abc"), Some("/m/a b.mp3".into()));
        assert_eq!(wanted("/abd?p=%2Fm%2Fa.mp3", "abc"), None);
        assert_eq!(wanted("/?p=%2Fm%2Fa.mp3", "abc"), None);
        assert_eq!(wanted("/abc?p=%2Fetc%2Fpasswd", "abc"), None);
    }
}
