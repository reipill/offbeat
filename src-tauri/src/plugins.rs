//! Plugins. The ones in the store come from the "plugins" release of Offbeat's own GitHub repository. The store list is signed with the same key as the app's updates and holds the
//! fingerprint (SHA-256) of every plugin, so only files published from that repository are used.
//!
//! A plugin is one ".obp" file: "OBP1", the length of a JSON list of its files (4 bytes, little
//! endian), that list, and then the files one after another.

use base64::Engine as _;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

const RELEASE: &str = "https://github.com/reipill/offbeat/releases/download/plugins";
/// While developing, "npm run tauri dev" builds the plugins in /plugins and offers those instead.
const LOCAL: &str = "http://localhost:1420/__plugins";
const MAX_SIZE: u64 = 200 * 1024 * 1024;

/// The list last read and checked. Installing goes by this one, not by what the page says.
static STORE: Mutex<Vec<serde_json::Value>> = Mutex::new(Vec::new());

#[derive(Deserialize)]
struct Signed {
    data: String,
    #[serde(default)]
    sig: String,
}
#[derive(Deserialize)]
struct List {
    plugins: Vec<serde_json::Value>,
}
#[derive(Deserialize)]
struct Packed {
    name: String,
    size: usize,
}

/// Lowercase letters, digits, "-", "_" and "." only, so a name can never lead out of its folder.
fn plain(name: &str) -> bool {
    !name.is_empty()
        && name.len() < 100
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "-_.".contains(c))
}

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let d = crate::storage::data_dir(app)?.join("plugins");
    std::fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

/// Both the key and the signature are base64 of minisign's text files, as Tauri writes them.
fn check(data: &str, sig: &str, key: &str) -> Result<(), String> {
    let text = |b64: &str| -> Option<String> { String::from_utf8(base64::engine::general_purpose::STANDARD.decode(b64.trim()).ok()?).ok() };
    let bad = || "The plugin list isn't signed by Offbeat, so it wasn't used.".to_string();
    let key = minisign_verify::PublicKey::decode(&text(key).ok_or_else(bad)?).map_err(|_| bad())?;
    let sig = minisign_verify::Signature::decode(&text(sig).ok_or_else(bad)?).map_err(|_| bad())?;
    key.verify(data.as_bytes(), &sig, true).map_err(|_| bad())
}

fn update_key(app: &AppHandle) -> Option<String> {
    Some(app.config().plugins.0.get("updater")?.get("pubkey")?.as_str()?.to_string())
}

/// Development builds can also use a folder made by "node scripts/build-plugins.mjs".
fn local_folder() -> Option<PathBuf> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var_os("OFFBEAT_PLUGINS").map(PathBuf::from)
}

async fn fetch(name: &str, progress: impl FnMut(u64, u64)) -> Result<Vec<u8>, String> {
    if let Some(d) = local_folder() {
        return std::fs::read(d.join(name)).map_err(|e| e.to_string());
    }
    let base = if cfg!(debug_assertions) { LOCAL } else { RELEASE };
    download(&format!("{base}/{name}"), MAX_SIZE, progress).await
}

async fn download(url: &str, max: u64, mut progress: impl FnMut(u64, u64)) -> Result<Vec<u8>, String> {
    let mut resp = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?
        .get(url)
        .header("User-Agent", "Offbeat")
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| if e.is_connect() || e.is_timeout() { "couldn't reach GitHub".to_string() } else { format!("GitHub said: {}", e.status().map_or("no".into(), |s| s.to_string())) })?;
    let total = resp.content_length().unwrap_or(0);
    let mut buf = Vec::new();
    let mut last = 0;
    while let Some(chunk) = resp.chunk().await.map_err(|_| "the download was interrupted".to_string())? {
        buf.extend_from_slice(&chunk);
        let got = buf.len() as u64;
        if got > max {
            return Err("it's too large".into());
        }
        if got - last > 200 * 1024 {
            last = got;
            progress(got, total);
        }
    }
    Ok(buf)
}

/// Reads the store list, checks its signature and returns it.
#[tauri::command]
pub async fn plugins_store(app: AppHandle, api: u32) -> Result<String, String> {
    let raw = fetch(&format!("index-{api}.json"), |_, _| {}).await?;
    let signed: Signed = serde_json::from_slice(&raw).map_err(|_| "the plugin list couldn't be read".to_string())?;
    // Local plugins while developing aren't signed.
    if !cfg!(debug_assertions) {
        check(&signed.data, &signed.sig, &update_key(&app).ok_or("no key")?)?;
    }
    let list: List = serde_json::from_str(&signed.data).map_err(|_| "the plugin list couldn't be read".to_string())?;
    *STORE.lock().unwrap() = list.plugins;
    Ok(signed.data)
}

/// Takes a plugin's file apart: every file's name and contents.
fn unpack(bytes: &[u8]) -> Option<Vec<(String, &[u8])>> {
    let rest = bytes.strip_prefix(b"OBP1")?;
    let (len, rest) = rest.split_at_checked(4)?;
    let (head, mut body) = rest.split_at_checked(u32::from_le_bytes(len.try_into().ok()?) as usize)?;
    let mut out = Vec::new();
    for f in serde_json::from_slice::<Vec<Packed>>(head).ok()? {
        if !plain(&f.name) || f.name == "plugin.json" {
            return None;
        }
        let (data, more) = body.split_at_checked(f.size)?;
        out.push((f.name, data));
        body = more;
    }
    body.is_empty().then_some(out)
}

/// Downloads a plugin from the store, checks it and puts it in place. Returns its info.
#[tauri::command]
pub async fn plugin_install(app: AppHandle, id: String) -> Result<String, String> {
    let known = || STORE.lock().unwrap().iter().find(|p| p["id"] == id.as_str()).cloned();
    let info = known().ok_or("it's not in the store")?;
    let (Some(file), Some(sha)) = (info["file"].as_str(), info["sha256"].as_str()) else { return Err("its entry in the store is broken".into()) };
    if !plain(&id) || !plain(file) {
        return Err("its entry in the store is broken".into());
    }
    let size = info["size"].as_u64().unwrap_or(0);
    let bytes = fetch(file, |done, total| {
        let _ = app.emit("plugin-progress", serde_json::json!({ "id": id, "done": done, "total": if total > 0 { total } else { size } }));
    })
    .await?;
    if hex::encode(Sha256::digest(&bytes)) != sha {
        return Err("the download doesn't match the store, so it wasn't installed".into());
    }
    let files = unpack(&bytes).ok_or("the file is broken")?;
    let files: Vec<_> = files.into_iter().map(|(n, d)| (n, d.to_vec())).collect();
    put(&app, &id, &files, &info)?;
    Ok(info.to_string())
}

/// Puts a plugin's files in place. Written next to it first, so a half-written one is never used.
fn put(app: &AppHandle, id: &str, files: &[(String, Vec<u8>)], info: &serde_json::Value) -> Result<(), String> {
    let root = dir(app)?;
    let tmp = root.join(format!(".new-{id}"));
    let to = root.join(id);
    let save = || -> std::io::Result<()> {
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp)?;
        for (name, data) in files {
            std::fs::write(tmp.join(name), data)?;
        }
        std::fs::write(tmp.join("plugin.json"), info.to_string())?;
        if to.exists() {
            std::fs::remove_dir_all(&to)?;
        }
        std::fs::rename(&tmp, &to)
    };
    save().map_err(|e| format!("couldn't save it: {e}"))
}

// ---------------------------------------------------------------------- custom plugins

// Plugins the user adds from someone's GitHub repository or a folder of their own. Nobody checked
// these, so they're looked at first and only put in place after the user said yes to exactly the
// files that were looked at. Their ids start with "x-", so they can't pass for one from the store.

const CUSTOM_MAX: u64 = 50 * 1024 * 1024;

struct Looked {
    id: String,
    files: Vec<(String, Vec<u8>)>,
    info: serde_json::Value,
}
static LOOKED: Mutex<Option<Looked>> = Mutex::new(None);

/// "https://github.com/owner/repo", with or without "/tree/branch/folder": where to download it,
/// and the folder inside.
fn github(link: &str) -> Option<(String, String)> {
    let link = link.trim().trim_end_matches('/');
    let link = link.split(['?', '#']).next()?;
    let path = ["https://github.com/", "http://github.com/", "https://www.github.com/", "github.com/"].iter().find_map(|p| link.strip_prefix(p)).unwrap_or(link);
    let ok = |s: &str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() < 2 || !parts.iter().all(|p| ok(p)) {
        return None;
    }
    let (owner, repo) = (parts[0], parts[1].trim_end_matches(".git"));
    let (branch, folder) = match parts.get(2) {
        None => ("HEAD".to_string(), String::new()),
        Some(&"tree") if parts.len() > 3 => (format!("refs/heads/{}", parts[3]), parts[4..].join("/")),
        _ => return None,
    };
    Some((format!("https://codeload.github.com/{owner}/{repo}/zip/{branch}"), folder))
}

/// The files directly in a folder of a zip from GitHub (everything in it is inside one folder).
fn from_zip(bytes: Vec<u8>, folder: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
    use std::io::Read;
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|_| "the download is broken".to_string())?;
    let mut out = Vec::new();
    let mut left = CUSTOM_MAX;
    for i in 0..zip.len() {
        let f = zip.by_index(i).map_err(|e| e.to_string())?;
        let Some((_, inside)) = f.name().split_once('/') else { continue };
        let name = if folder.is_empty() { Some(inside) } else { inside.strip_prefix(folder).and_then(|r| r.strip_prefix('/')) };
        let Some(name) = name.filter(|n| plain(n)).map(String::from) else { continue };
        let mut data = Vec::new();
        f.take(left + 1).read_to_end(&mut data).map_err(|e| e.to_string())?;
        left = left.checked_sub(data.len() as u64).ok_or("it's too large (50 MB at most)")?;
        out.push((name, data));
    }
    Ok(out)
}

fn from_folder(at: &str) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut out = Vec::new();
    let mut left = CUSTOM_MAX;
    for e in std::fs::read_dir(at).map_err(|e| format!("couldn't open the folder: {e}"))?.flatten() {
        let Some(name) = e.file_name().to_str().filter(|n| plain(n)).map(String::from) else { continue };
        let Ok(meta) = std::fs::metadata(e.path()) else { continue };
        if !meta.is_file() {
            continue;
        }
        left = left.checked_sub(meta.len()).ok_or("it's too large (50 MB at most)")?;
        out.push((name, std::fs::read(e.path()).map_err(|e| e.to_string())?));
    }
    Ok(out)
}

fn slug(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-").chars().take(60).collect()
}

fn describe(mut files: Vec<(String, Vec<u8>)>, kind: &str, at: &str) -> Result<Looked, String> {
    files.sort();
    let take = |files: &[(String, Vec<u8>)], name: &str| files.iter().find(|f| f.0 == name).map(|f| f.1.clone());
    let head = take(&files, "plugin.json").ok_or("there's no plugin.json there, so it isn't a plugin for Offbeat")?;
    let head: serde_json::Value = serde_json::from_slice(&head).map_err(|e| format!("its plugin.json has a mistake: {e}"))?;
    if take(&files, "plugin.js").is_none() {
        return Err("its plugin.js is missing".into());
    }
    let text = |key: &str, max: usize| head[key].as_str().unwrap_or("").trim().chars().take(max).collect::<String>();
    let name = text("name", 60);
    let id = slug(&if text("id", 60).is_empty() { name.clone() } else { text("id", 60) });
    if name.is_empty() || id.is_empty() {
        return Err("its plugin.json needs an id and a name".into());
    }
    let thumb = [("thumb.webp", "webp"), ("thumb.png", "png"), ("thumb.jpg", "jpeg"), ("thumb.gif", "gif")]
        .iter()
        .find_map(|(n, t)| take(&files, n).filter(|d| d.len() < 3_000_000).map(|d| format!("data:image/{t};base64,{}", base64::engine::general_purpose::STANDARD.encode(d))))
        .unwrap_or_default();
    let mut hash = Sha256::new();
    for (n, d) in &files {
        hash.update((n.len() as u64).to_le_bytes());
        hash.update(n);
        hash.update((d.len() as u64).to_le_bytes());
        hash.update(d);
    }
    let id = format!("x-{id}");
    let info = serde_json::json!({
        "id": id,
        "name": name,
        "author": text("author", 60),
        "tagline": text("tagline", 200),
        "about": text("about", 4000),
        "version": if text("version", 20).is_empty() { "1.0.0".to_string() } else { text("version", 20) },
        "api": head["offbeat"].as_u64().unwrap_or(1),
        "size": files.iter().map(|f| f.1.len()).sum::<usize>(),
        "sha256": hex::encode(hash.finalize()),
        "thumb": thumb,
        "needs": {},
        "custom": { "kind": kind, "at": at },
    });
    files.retain(|f| f.0 != "plugin.json");
    Ok(Looked { id, files, info })
}

/// Reads a custom plugin without installing it, and returns its info.
#[tauri::command]
pub async fn plugin_look(kind: String, at: String) -> Result<String, String> {
    let files = match kind.as_str() {
        "github" => {
            let (url, folder) = github(&at).ok_or("that isn't a link to a GitHub repository")?;
            let bytes = download(&url, CUSTOM_MAX, |_, _| {}).await.map_err(|e| if e.contains("404") { "there's no public repository there".to_string() } else { e })?;
            from_zip(bytes, &folder)?
        }
        "folder" => from_folder(&at)?,
        _ => return Err("unknown kind".into()),
    };
    let looked = describe(files, &kind, &at)?;
    let info = looked.info.to_string();
    *LOOKED.lock().unwrap() = Some(looked);
    Ok(info)
}

/// Installs what was just looked at, if it's still the one with this fingerprint.
#[tauri::command]
pub fn plugin_add(app: AppHandle, sha256: String) -> Result<String, String> {
    let looked = LOOKED.lock().unwrap().take().filter(|l| l.info["sha256"] == sha256.as_str()).ok_or("it changed in the meantime, try again")?;
    put(&app, &looked.id, &looked.files, &looked.info)?;
    Ok(looked.info.to_string())
}

/// Makes a folder with a small working plugin to start from. Returns where it is.
#[tauri::command]
pub fn plugin_new(folder: String, name: String) -> Result<String, String> {
    let name: String = name.chars().filter(|c| !c.is_control() && !"\"\\`$<>".contains(*c)).collect::<String>().trim().chars().take(60).collect();
    let id = slug(&name);
    if id.is_empty() {
        return Err("Give it a name with some letters in it.".into());
    }
    let to = PathBuf::from(folder).join(&id);
    if to.exists() {
        return Err(format!("There's already a folder called {id} there."));
    }
    std::fs::create_dir_all(&to).map_err(|e| e.to_string())?;
    for (file, text) in [
        ("plugin.json", include_str!("plugin-template/plugin.json")),
        ("plugin.js", include_str!("plugin-template/plugin.js")),
        ("style.css", include_str!("plugin-template/style.css")),
        ("README.md", include_str!("plugin-template/README.md")),
    ] {
        std::fs::write(to.join(file), text.replace("NEW_ID", &id).replace("NEW_NAME", &name)).map_err(|e| e.to_string())?;
    }
    Ok(to.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn plugins_installed(app: AppHandle) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir(&app)?).map_err(|e| e.to_string())?.flatten() {
        if e.file_name().to_str().is_some_and(plain) {
            if let Ok(text) = std::fs::read_to_string(e.path().join("plugin.json")) {
                out.push(text);
            }
        }
    }
    Ok(out)
}

/// One of a plugin's files.
#[tauri::command]
pub async fn plugin_file(app: AppHandle, id: String, name: String) -> Result<tauri::ipc::Response, String> {
    if !plain(&id) || !plain(&name) {
        return Err("bad name".into());
    }
    let path = dir(&app)?.join(id).join(name);
    tokio::task::spawn_blocking(move || std::fs::read(path))
        .await
        .map_err(|e| e.to_string())?
        .map(tauri::ipc::Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn plugin_remove(app: AppHandle, id: String) -> Result<(), String> {
    if !plain(&id) {
        return Err("bad name".into());
    }
    let d = dir(&app)?.join(id);
    if d.exists() {
        std::fs::remove_dir_all(d).map_err(|e| format!("Couldn't delete the plugin: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_inside() {
        for bad in ["", "..", ".x", "a/b", "a\\b", "A", "c:x"] {
            assert!(!plain(bad), "{bad}");
        }
        assert!(plain("japanese-dictionary") && plain("tid_pos.dat.gz.bin"));
    }

    fn pack(head: &str, body: &[u8]) -> Vec<u8> {
        [b"OBP1".as_slice(), &(head.len() as u32).to_le_bytes(), head.as_bytes(), body].concat()
    }

    #[test]
    fn unpacks_only_whole_files() {
        let ok = pack(r#"[{"name":"a.js","size":2},{"name":"b.css","size":1}]"#, b"xyz");
        let files = unpack(&ok).unwrap();
        assert_eq!(files[0], ("a.js".into(), b"xy".as_slice()));
        assert_eq!(files[1].1, b"z");
        assert!(unpack(&ok[..ok.len() - 1]).is_none());
        assert!(unpack(&pack(r#"[{"name":"../a","size":1}]"#, b"x")).is_none());
        assert!(unpack(b"zip").is_none());
    }

    #[test]
    fn github_links() {
        let zip = |l| github(l).map(|x| x.0.replace("https://codeload.github.com/", "") + "|" + &x.1);
        assert_eq!(zip("https://github.com/a/b.git").unwrap(), "a/b/zip/HEAD|");
        assert_eq!(zip("a/b").unwrap(), "a/b/zip/HEAD|");
        assert_eq!(zip("https://github.com/a/b/tree/main/x/y/").unwrap(), "a/b/zip/refs/heads/main|x/y");
        for bad in ["a", "https://evil.com/a/b/c", "a/../b", "https://github.com/a/b/blob/main/x.js", ""] {
            assert!(github(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn takes_only_the_plugins_folder_from_a_zip() {
        use std::io::Write;
        let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for n in ["repo-1/README.md", "repo-1/plugin.js", "repo-1/fun/plugin.js", "repo-1/fun/deep/x.js", "repo-1/funny/no.js", "repo-1/../out.js"] {
            z.start_file(n, zip::write::SimpleFileOptions::default()).unwrap();
            z.write_all(n.as_bytes()).unwrap();
        }
        let bytes = z.finish().unwrap().into_inner();
        let names = |f: &str| from_zip(bytes.clone(), f).unwrap().into_iter().map(|x| String::from_utf8(x.1).unwrap()).collect::<Vec<_>>();
        assert_eq!(names(""), ["repo-1/plugin.js"]);
        assert_eq!(names("fun"), ["repo-1/fun/plugin.js"]);
    }

    #[test]
    fn describes_the_template() {
        let base = std::env::temp_dir().join(format!("offbeat-plugin-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let at = plugin_new(base.to_string_lossy().into(), "My \"Cool\" Plugin!".into()).unwrap();
        assert!(plugin_new(base.to_string_lossy().into(), "my cool plugin".into()).is_err());
        let l = describe(from_folder(&at).unwrap(), "folder", &at).unwrap();
        assert_eq!((l.id.as_str(), l.info["name"].as_str()), ("x-my-cool-plugin", Some("My Cool Plugin!")));
        assert!(describe(vec![("plugin.js".into(), vec![])], "folder", "").is_err());
        std::fs::remove_dir_all(base).unwrap();
    }

    /// Made with "tauri signer" and a throwaway key.
    #[test]
    fn checks_signatures() {
        let (key, sig) = (include_str!("testdata/plugin-test.pub"), include_str!("testdata/plugin-test.sig"));
        assert!(check("{\"plugins\":[]}", sig, key).is_ok());
        assert!(check("{\"plugins\":[1]}", sig, key).is_err());
        assert!(check("{\"plugins\":[]}", "", key).is_err());
    }
}
