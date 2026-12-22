//! What devices say to each other, and how it's framed on the wire.
//!
//! Every frame is `[length: u32][kind: u8][payload]`. Messages are JSON compressed with
//! deflate; pictures and audio go as raw bytes. Every read has a size limit, so another
//! device can't make this one allocate unbounded memory.

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use super::store::{Records, VersionVector};

/// Bumped when the conversation changes in a way older versions can't follow.
pub const PROTOCOL_VERSION: u32 = 1;

pub const KIND_MSG: u8 = 0;
pub const KIND_BLOB: u8 = 1;
pub const KIND_CHUNK: u8 = 2;

/// Largest compressed message (a first sync of a big library fits easily).
pub const MAX_MSG_FRAME: usize = 64 * 1024 * 1024;
/// Largest message after decompressing.
pub const MAX_MSG_JSON: usize = 256 * 1024 * 1024;
/// Largest picture (covers and banners are re-encoded to well under this; profile GIFs are the big ones).
pub const MAX_BLOB: usize = 12 * 1024 * 1024;
/// Audio is sent in pieces of this size.
pub const CHUNK: usize = 256 * 1024;

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "t")]
pub enum Msg {
    /// First thing each side says in a sync.
    Hello { v: u32, vv: VersionVector, name: String },
    /// Everything the other side hasn't seen, plus the sender's version vector.
    Delta { recs: Records, vv: VersionVector },
    /// Pictures this side is missing (by hash).
    Want { blobs: Vec<String> },
    /// Sent after the requested pictures.
    BlobsDone,
    Done,

    // ------------------------------------------------ pairing
    /// `probe`: just asking for the name (to list nearby devices).
    PairHello { v: u32, name: String, probe: bool },
    /// SPAKE2 message (the code itself is never sent).
    PairKey { msg: Vec<u8> },
    /// Proof that both sides used the same code.
    PairConfirm { mac: Vec<u8> },
    PairResult { ok: bool, reason: Option<String> },

    // ------------------------------------------------ sending songs (local network only)
    Offer { songs: Vec<OfferSong>, total_bytes: u64 },
    /// Ids of the songs the receiver wants (it skips ones it already has).
    /// `videos`: songs whose music video it wants too (older versions don't say, and get none).
    Accept {
        ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        videos: Vec<String>,
    },
    Decline { reason: String },
    /// One song is about to follow as chunks.
    /// `part`: "video" or "sound" for the music video that goes with the song.
    FileStart {
        id: String,
        name: String,
        size: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        part: Option<String>,
    },
    FileEnd { id: String, sha256: String },
    /// Receiver's answer once a file is saved (or not).
    FileSaved { id: String, ok: bool, path: Option<String> },
    TransferDone,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OfferSong {
    pub id: String,
    pub title: String,
    pub artists: Vec<String>,
    pub duration_ms: u64,
    pub size: u64,
    pub ext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<OfferVideo>,
}

/// The song's music video (always an mp4) and that video's own sound (an m4a).
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct OfferVideo {
    pub size: u64,
    pub audio_size: Option<u64>,
    pub ms: Option<u64>,
    /// Which parts play and so on. Only passed along to the app.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup: Option<serde_json::Value>,
}

#[derive(Debug)]
pub enum Frame {
    Msg(Msg),
    Blob { hash: [u8; 32], data: Vec<u8> },
    Chunk(Vec<u8>),
}

#[derive(Debug)]
pub enum ProtoError {
    Io(std::io::Error),
    TooLarge(usize),
    Bad(String),
    Closed,
}

impl std::fmt::Display for ProtoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProtoError::Io(e) => write!(f, "connection error: {e}"),
            ProtoError::TooLarge(n) => write!(f, "the other device sent too much at once ({n} bytes)"),
            ProtoError::Bad(s) => write!(f, "the other device sent something unexpected: {s}"),
            ProtoError::Closed => write!(f, "the other device hung up"),
        }
    }
}

impl From<std::io::Error> for ProtoError {
    fn from(e: std::io::Error) -> Self {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtoError::Closed
        } else {
            ProtoError::Io(e)
        }
    }
}

fn compress(json: &[u8]) -> Vec<u8> {
    let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(6));
    enc.write_all(json).expect("writing to memory");
    enc.finish().expect("writing to memory")
}

fn decompress(data: &[u8]) -> Result<Vec<u8>, ProtoError> {
    let mut out = Vec::new();
    // Read one byte past the limit to notice a "zip bomb".
    flate2::read::DeflateDecoder::new(data)
        .take(MAX_MSG_JSON as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|e| ProtoError::Bad(format!("bad compression: {e}")))?;
    if out.len() > MAX_MSG_JSON {
        return Err(ProtoError::TooLarge(out.len()));
    }
    Ok(out)
}

pub fn encode_msg(msg: &Msg) -> Vec<u8> {
    let json = serde_json::to_vec(msg).expect("messages always serialize");
    compress(&json)
}

async fn write_frame<W: AsyncWrite + Unpin>(w: &mut W, kind: u8, parts: &[&[u8]]) -> Result<usize, ProtoError> {
    let len: usize = 1 + parts.iter().map(|p| p.len()).sum::<usize>();
    let len32 = u32::try_from(len).map_err(|_| ProtoError::TooLarge(len))?;
    w.write_all(&len32.to_be_bytes()).await?;
    w.write_all(&[kind]).await?;
    for p in parts {
        w.write_all(p).await?;
    }
    Ok(4 + len)
}

/// Returns the bytes written (for the data counter).
pub async fn send<W: AsyncWrite + Unpin>(w: &mut W, msg: &Msg) -> Result<usize, ProtoError> {
    let body = encode_msg(msg);
    if body.len() > MAX_MSG_FRAME {
        return Err(ProtoError::TooLarge(body.len()));
    }
    write_frame(w, KIND_MSG, &[&body]).await
}

pub async fn send_blob<W: AsyncWrite + Unpin>(w: &mut W, hash: &[u8; 32], data: &[u8]) -> Result<usize, ProtoError> {
    if data.len() > MAX_BLOB {
        return Err(ProtoError::TooLarge(data.len()));
    }
    write_frame(w, KIND_BLOB, &[hash, data]).await
}

pub async fn send_chunk<W: AsyncWrite + Unpin>(w: &mut W, data: &[u8]) -> Result<usize, ProtoError> {
    write_frame(w, KIND_CHUNK, &[data]).await
}

/// Reads one frame. `allow` limits which kinds are acceptable at this point.
pub async fn recv<R: AsyncRead + Unpin>(r: &mut R, allow: &[u8]) -> Result<(Frame, usize), ProtoError> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).await?;
    let len = u32::from_be_bytes(len) as usize;
    if len == 0 {
        return Err(ProtoError::Bad("empty frame".into()));
    }
    let mut kind = [0u8; 1];
    r.read_exact(&mut kind).await?;
    let kind = kind[0];
    if !allow.contains(&kind) {
        return Err(ProtoError::Bad(format!("unexpected frame kind {kind}")));
    }
    let limit = match kind {
        KIND_MSG => MAX_MSG_FRAME,
        KIND_BLOB => MAX_BLOB + 32,
        KIND_CHUNK => CHUNK,
        _ => return Err(ProtoError::Bad("unknown frame kind".into())),
    };
    let body_len = len - 1;
    if body_len > limit {
        return Err(ProtoError::TooLarge(body_len));
    }
    let mut body = vec![0u8; body_len];
    r.read_exact(&mut body).await?;
    let total = 4 + len;
    let frame = match kind {
        KIND_MSG => {
            let json = decompress(&body)?;
            let msg: Msg = serde_json::from_slice(&json).map_err(|e| ProtoError::Bad(format!("bad message: {e}")))?;
            Frame::Msg(msg)
        }
        KIND_BLOB => {
            if body.len() < 32 {
                return Err(ProtoError::Bad("short picture".into()));
            }
            let mut hash = [0u8; 32];
            hash.copy_from_slice(&body[..32]);
            Frame::Blob { hash, data: body[32..].to_vec() }
        }
        _ => Frame::Chunk(body),
    };
    Ok((frame, total))
}

/// Reads a frame that must be a message.
pub async fn recv_msg<R: AsyncRead + Unpin>(r: &mut R) -> Result<(Msg, usize), ProtoError> {
    match recv(r, &[KIND_MSG]).await? {
        (Frame::Msg(m), n) => Ok((m, n)),
        _ => Err(ProtoError::Bad("expected a message".into())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn round_trip_and_limits() {
        let (mut a, mut b) = tokio::io::duplex(1 << 20);
        send(&mut a, &Msg::Want { blobs: vec!["ab".into()] }).await.unwrap();
        send_blob(&mut a, &[7u8; 32], b"picture").await.unwrap();
        match recv_msg(&mut b).await.unwrap().0 {
            Msg::Want { blobs } => assert_eq!(blobs, vec!["ab".to_string()]),
            m => panic!("{m:?}"),
        }
        match recv(&mut b, &[KIND_BLOB]).await.unwrap().0 {
            Frame::Blob { hash, data } => {
                assert_eq!(hash, [7u8; 32]);
                assert_eq!(data, b"picture");
            }
            f => panic!("{f:?}"),
        }
        // A frame claiming to be huge is refused before reading it.
        a.write_all(&(u32::MAX).to_be_bytes()).await.unwrap();
        a.write_all(&[KIND_MSG]).await.unwrap();
        assert!(matches!(recv(&mut b, &[KIND_MSG]).await, Err(ProtoError::TooLarge(_))));
    }

    #[tokio::test]
    async fn refuses_unexpected_kinds_and_bombs() {
        let (mut a, mut b) = tokio::io::duplex(1 << 20);
        send_chunk(&mut a, b"audio").await.unwrap();
        assert!(recv(&mut b, &[KIND_MSG]).await.is_err());

        // Deflate bomb: tiny frame that expands past the limit.
        let zeros = vec![0u8; 8 * 1024 * 1024];
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::best());
        for _ in 0..(MAX_MSG_JSON / zeros.len() + 2) {
            enc.write_all(&zeros).unwrap();
        }
        let bomb = enc.finish().unwrap();
        assert!(decompress(&bomb).is_err());
    }
}
