//! Playlist covers and banners that sync between devices.
//!
//! A picture the user picked is shrunk and re-encoded once (so a huge PNG never goes over the
//! network), then stored under its SHA-256 hash. Devices refer to pictures by hash and only
//! ask for ones they don't have, so each picture crosses the network once.

use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Banners are shown across the window; this is plenty and keeps them around 100-250 KB.
const MAX_SIDE: u32 = 1600;
const JPEG_QUALITY: u8 = 82;

pub struct Blobs {
    dir: PathBuf,
    /// Original picture path (plus its modified time) -> hash, so it's processed once.
    known: Mutex<HashMap<(PathBuf, u128), String>>,
}

pub fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl Blobs {
    pub fn new(dir: PathBuf) -> Self {
        Blobs { dir, known: Mutex::new(HashMap::new()) }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn path(&self, hash: &str) -> Option<PathBuf> {
        is_hash(hash).then(|| self.dir.join(format!("{hash}.jpg")))
    }

    pub fn has(&self, hash: &str) -> bool {
        self.path(hash).map(|p| p.is_file()).unwrap_or(false)
    }

    pub fn read(&self, hash: &str) -> Option<Vec<u8>> {
        std::fs::read(self.path(hash)?).ok()
    }

    /// The hash for a picture file on this device: pictures already in the store are named
    /// by their hash; others (a cover the user just picked) are shrunk and added.
    pub fn hash_of_file(&self, path: &Path) -> Result<String, String> {
        if path.parent() == Some(self.dir.as_path()) {
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if is_hash(stem) && path.is_file() {
                    return Ok(stem.to_string());
                }
            }
        }
        let mtime = std::fs::metadata(path)
            .and_then(|m| m.modified())
            .map_err(|e| format!("Couldn't read picture: {e}"))?
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let key = (path.to_path_buf(), mtime);
        if let Some(h) = self.known.lock().unwrap().get(&key) {
            if self.has(h) {
                return Ok(h.clone());
            }
        }
        let bytes = std::fs::read(path).map_err(|e| format!("Couldn't read picture: {e}"))?;
        let jpeg = shrink(&bytes)?;
        let hash = hex::encode(Sha256::digest(&jpeg));
        self.write(&hash, &jpeg)?;
        self.known.lock().unwrap().insert(key, hash.clone());
        Ok(hash)
    }

    /// Stores a picture another device sent, after checking it is what it claims to be.
    pub fn store_received(&self, hash: &str, data: &[u8]) -> Result<(), String> {
        if !is_hash(hash) {
            return Err("bad picture name".into());
        }
        if hex::encode(Sha256::digest(data)) != hash {
            return Err("picture doesn't match its hash".into());
        }
        // Only real JPEGs we can decode are kept.
        if image::guess_format(data).ok() != Some(image::ImageFormat::Jpeg) || image::load_from_memory(data).is_err() {
            return Err("not a picture".into());
        }
        self.write(hash, data)
    }

    fn write(&self, hash: &str, data: &[u8]) -> Result<(), String> {
        std::fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let target = self.path(hash).ok_or("bad picture name")?;
        if target.is_file() {
            return Ok(());
        }
        let tmp = target.with_extension("part");
        std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())
    }

    /// Deletes pictures nothing refers to any more.
    pub fn prune(&self, keep: &std::collections::HashSet<String>) -> usize {
        let Ok(rd) = std::fs::read_dir(&self.dir) else { return 0 };
        let mut n = 0;
        for e in rd.flatten() {
            let p = e.path();
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
            if is_hash(&stem) && !keep.contains(&stem) && std::fs::remove_file(&p).is_ok() {
                n += 1;
            }
        }
        n
    }
}

/// Decodes any supported picture, fits it in MAX_SIDE, and encodes a JPEG.
fn shrink(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let img = image::load_from_memory(bytes).map_err(|e| format!("Couldn't open picture: {e}"))?;
    let img = if img.width() > MAX_SIDE || img.height() > MAX_SIDE {
        img.resize(MAX_SIDE, MAX_SIDE, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    let rgb = img.to_rgb8();
    let mut out = Vec::new();
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY);
    enc.encode_image(&rgb).map_err(|e| format!("Couldn't encode picture: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("offbeat-blobs-{}", rand::random::<u64>()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn shrinks_hashes_and_verifies() {
        let dir = tmp();
        let b = Blobs::new(dir.join("blobs"));
        let src = dir.join("big.png");
        image::RgbImage::from_fn(3000, 1000, |x, y| image::Rgb([(x % 255) as u8, (y % 255) as u8, 80])).save(&src).unwrap();
        let h = b.hash_of_file(&src).unwrap();
        assert!(b.has(&h));
        let data = b.read(&h).unwrap();
        let img = image::load_from_memory(&data).unwrap();
        assert_eq!(img.width(), 1600);
        // Same file again: same hash, no rework.
        assert_eq!(b.hash_of_file(&src).unwrap(), h);
        // The stored copy maps to itself.
        assert_eq!(b.hash_of_file(&b.path(&h).unwrap()).unwrap(), h);

        let other = Blobs::new(dir.join("other"));
        assert!(other.store_received(&h, &data).is_ok());
        assert!(other.store_received(&h, b"not it").is_err());
        let fake = hex::encode(Sha256::digest(b"<script>"));
        assert!(other.store_received(&fake, b"<script>").is_err());
        assert!(other.path("../../etc/passwd").is_none());
        std::fs::remove_dir_all(dir).ok();
    }
}
