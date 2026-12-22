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
    known: Mutex<HashMap<(PathBuf, u128, bool), String>>,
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
        self.hash_with(path, false)
    }

    /// Like `hash_of_file`, for profile pictures: GIFs stay animated and see-through pictures
    /// stay see-through.
    pub fn hash_of_pic(&self, path: &Path) -> Result<String, String> {
        self.hash_with(path, true)
    }

    fn hash_with(&self, path: &Path, keep: bool) -> Result<String, String> {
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
        let key = (path.to_path_buf(), mtime, keep);
        if let Some(h) = self.known.lock().unwrap().get(&key) {
            if self.has(h) {
                return Ok(h.clone());
            }
        }
        let bytes = std::fs::read(path).map_err(|e| format!("Couldn't read picture: {e}"))?;
        let jpeg = if keep { shrink_pic(bytes)? } else { shrink(&bytes)? };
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
        // Only real pictures we can decode are kept.
        use image::ImageFormat::{Gif, Jpeg, Png, WebP};
        if !matches!(image::guess_format(data), Ok(Jpeg | Gif | Png | WebP)) || image::load_from_memory(data).is_err() {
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

/// Animated pictures up to this size are sent as they are; bigger ones become a still.
const MAX_ANIMATED: usize = 10 * 1024 * 1024;
/// See-through pictures are PNGs, which are bigger, so they're made a bit smaller.
const MAX_SIDE_PNG: u32 = 900;

fn shrink_pic(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let format = image::guess_format(&bytes).ok();
    let animated = format == Some(image::ImageFormat::Gif) || (format == Some(image::ImageFormat::WebP) && bytes.windows(4).take(4096).any(|w| w == b"ANIM"));
    if animated && bytes.len() <= MAX_ANIMATED {
        image::load_from_memory(&bytes).map_err(|e| format!("Couldn't open picture: {e}"))?;
        return Ok(bytes);
    }
    let img = image::load_from_memory(&bytes).map_err(|e| format!("Couldn't open picture: {e}"))?;
    let see_through = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p[3] < 250);
    if !see_through {
        return shrink(&bytes);
    }
    let img = if img.width() > MAX_SIDE_PNG || img.height() > MAX_SIDE_PNG {
        img.resize(MAX_SIDE_PNG, MAX_SIDE_PNG, image::imageops::FilterType::Lanczos3)
    } else {
        img
    };
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).map_err(|e| format!("Couldn't encode picture: {e}"))?;
    Ok(out.into_inner())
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

        // Profile pictures: a GIF goes as it is, a see-through PNG stays see-through.
        let gif = dir.join("a.gif");
        image::RgbImage::from_pixel(20, 20, image::Rgb([200, 10, 10])).save(&gif).unwrap();
        let g = b.hash_of_pic(&gif).unwrap();
        assert_eq!(b.read(&g).unwrap(), std::fs::read(&gif).unwrap());
        assert_ne!(b.hash_of_file(&gif).unwrap(), g);
        let png = dir.join("a.png");
        image::RgbaImage::from_pixel(1200, 600, image::Rgba([1, 2, 3, 0])).save(&png).unwrap();
        let p = b.read(&b.hash_of_pic(&png).unwrap()).unwrap();
        let back = image::load_from_memory(&p).unwrap();
        assert_eq!(back.width(), 900);
        assert_eq!(back.to_rgba8().get_pixel(5, 5)[3], 0);

        let other = Blobs::new(dir.join("other"));
        assert!(other.store_received(&g, &b.read(&g).unwrap()).is_ok());
        assert!(other.store_received(&h, &data).is_ok());
        assert!(other.store_received(&h, b"not it").is_err());
        let fake = hex::encode(Sha256::digest(b"<script>"));
        assert!(other.store_received(&fake, b"<script>").is_err());
        assert!(other.path("../../etc/passwd").is_none());
        std::fs::remove_dir_all(dir).ok();
    }
}
