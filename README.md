<div align="center">

<img src="docs/icon.png" width="112" alt="Offbeat icon" />

# Offbeat

**A desktop music player that mirrors your Spotify playlists to real audio files you own.**

Sync playlists by link or from your account, download them in the quality you choose, and play them in a Spotify‑style app with a spinning record you can scratch, daily mixes, a weekly discovery list and a yearly recap.

![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Rust](https://img.shields.io/badge/Rust-backend-000000?logo=rust&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-555)

<img src="docs/screenshots/home.jpg" alt="Offbeat home screen" width="100%" />

</div>

---

## Contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Getting started](#getting-started)
- [Building the app](#building-the-app)
- [Connecting your Spotify account](#connecting-your-spotify-account-optional)
- [Discord Rich Presence](#discord-rich-presence-optional)
- [Where your data lives](#where-your-data-lives)
- [Project layout](#project-layout)
- [Known limits](#known-limits)

## Features

### Your library, synced
- **Add playlists by link**: any public Spotify playlist or album, no login needed.
- **Or from your Spotify account**: pick from your own playlists and add as many as you like in one go.
- **One‑way sync** with a re‑sync button. New songs come in, removed songs go out, and anything you **ignore** (lock icon) or **added by hand** is never touched.
- **Leftover files are your call**: when songs stop being in any playlist, Offbeat asks whether to delete the files or keep them.
- **Liked Songs**, **local playlists**, and **folders inside folders**, all drag‑and‑drop in the sidebar. Liked Songs and All Songs always stay on top.
- **Import your own files** (single files or whole folders); their tags and cover art are read automatically.

### Downloads
- **No manual setup**: the tools Offbeat downloads with (yt‑dlp, FFmpeg, Deno) are fetched automatically on first launch, and yt‑dlp keeps itself up to date.
- Matches each song to the best YouTube upload (duration, title, official "Topic" channels; skips live, cover and remix versions), then downloads it with **yt‑dlp**.
- **Per‑playlist download toggle**, like Spotify. Quality from *best available* down to 96 kbps.
- **Editable metadata** written into the files; your edits survive syncs.
- *Find a different match* to pick another upload or paste a link.

### Playback
- **Record player view**: the song's cover spins as a vinyl record, half off the edge of the screen, with a tonearm that trembles and bounces on the grooves. Behind it, a glowing **wave scrolls across a music staff at the song's real BPM**, with dynamics and *rit.* / *accel.* markings taken from the music.
- **Scratch the record**: drag it, or scroll on it to nudge its speed. The sound follows the record, forwards *and* backwards.
- **Synced lyrics**, full‑screen or in the Now Playing panel; click a line to jump to it.
- **Now Playing panel** with lyrics, artist info, credits and the queue.
- **Search bar** (`Ctrl+K`) to play any downloaded song on its own.
- **Discord Rich Presence**: "Listening to" with the song, artist, album art and a progress bar (see [Discord setup](#discord-rich-presence-optional)).

### Made for you
- **Daily Mixes**: six mixes of your own songs, grouped by genre, mood or decade, reshuffled at the start of each day.
- **Discover Weekly**: up to 45 new songs every Monday from YouTube Music radios seeded by what you play most. They stream as small temporary previews; import the ones you like.
- **Recently played**, **albums featuring songs you enjoy**, and **jump back in**.
- **Album pages** for your music, with songs you don't have shown greyed out and downloadable in one click.
- **Yearly Recap**: on December 31st Offbeat makes your year in music as tap‑through stories (minutes listened, top songs, artists, albums, genres, biggest month, listening personality), saved to re‑watch any time.

### Make it yours
- **Custom colors**: pick primary, secondary and accent colors with a color wheel, or use a preset. The default is *Domo*.
- **Playlist covers and colors**: change any playlist's name, description and cover; its header color matches the cover automatically, or you can pick one.
- **Updates itself**: when a new release is out, Offbeat offers to install it and restarts.
- **Custom title bar** in the app's colors, smooth animations throughout, and instant tooltips.

### Share
- **Export a playlist as a .zip** (cover, songs in order, name and description) to your Downloads folder, keeping the original files or converting them to MP3, M4A or Opus. Conversions never go above a song's own bitrate.
- **Import a playlist .zip** on any other computer running Offbeat.

### Privacy-friendly storage
- Everything Offbeat saves on its own (lyrics, tempo data, previews, lookups, listening history) is listed in **Settings → Saved data and cache**, with sizes and a button to clear each one. Song data you haven't played in a while is cleaned up automatically.

<details>
<summary><b>A hidden trick: make your own nightcore / daycore</b></summary>
<br />

Pause a song, open the record player, then flick or scroll the record. While paused, it keeps spinning at whatever speed you gave it (faster and higher, slower and deeper, or backwards), even after you close the record view. Press play, rest your hand on the record for a second, or start another song to go back to normal.

</details>

## Screenshots

<table>
  <tr>
    <td colspan="2"><img src="docs/screenshots/record-player.jpg" alt="Record player view" /><p align="center"><sub>The record player: scratchable vinyl, tonearm, and a wave that reads the music at its real tempo</sub></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/playlist.jpg" alt="Playlist page" /><p align="center"><sub>A synced playlist, with the header color taken from its cover</sub></p></td>
    <td width="50%"><img src="docs/screenshots/edit-details.jpg" alt="Edit details dialog" /><p align="center"><sub>Edit a playlist's name, description, cover and color</sub></p></td>
  </tr>
</table>

## Getting started

### What you need

**To use the app:** nothing extra. On first launch Offbeat downloads the free tools it needs (yt‑dlp, FFmpeg and Deno, about 90 MB in total) into its own data folder, with no admin rights needed, and keeps yt‑dlp up to date by itself. If you already have any of them installed, those are used instead. On Linux, also install GStreamer's codecs (see [Linux](#building-the-app)) so M4A and Opus play.

**To build it:** [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) (stable), and your OS's build tools: on Windows, "Desktop development with C++" from the Visual Studio Build Tools (WebView2 ships with Windows 11); on macOS, `xcode-select --install`; on Linux, see [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/).

### Run in development

```bash
npm install
npm run tauri dev
```

The first run compiles the Rust side and takes a few minutes. After that, frontend changes reload instantly.

## Building the app

```bash
npm run tauri build
```

Installers end up in `src-tauri/target/release/bundle/`. Tauri doesn't cross‑compile, so build each version on its own OS (or use [tauri-action](https://github.com/tauri-apps/tauri-action) on GitHub to build all three).

<details>
<summary><b>Windows</b></summary>

- `bundle/nsis/Offbeat_<version>_x64-setup.exe`: the installer to use
- `bundle/msi/Offbeat_<version>_x64_en-US.msi`: the same app as an MSI
- The app isn't code‑signed, so SmartScreen will warn on first run: **More info → Run anyway**.

</details>

<details>
<summary><b>macOS</b></summary>

Build on a Mac. You get `bundle/macos/Offbeat.app` and a `.dmg` in `bundle/dmg/`. For one build that runs on both Apple Silicon and Intel:

```bash
rustup target add x86_64-apple-darwin aarch64-apple-darwin
npm run tauri build -- --target universal-apple-darwin
```

The app isn't signed, so open it the first time with right‑click → **Open**.

</details>

<details>
<summary><b>Linux (Debian/Ubuntu, Fedora, AppImage)</b></summary>

```bash
sudo apt install -y build-essential curl wget file libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libayatana-appindicator3-dev
npm install && npm run tauri build
```

You get `.deb`, `.rpm` and `.AppImage`. Audio plays through GStreamer, so install its codecs where you run the app:

```bash
sudo apt install gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav
```

</details>

<details>
<summary><b>Arch Linux</b></summary>

```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool rustup nodejs npm
sudo pacman -S gst-plugins-good gst-plugins-bad gst-libav fuse2
rustup default stable
npm install
npm run tauri build -- --bundles appimage
```

If the AppImage step fails while stripping files, run it with `NO_STRIP=true` in front. The plain binary at `src-tauri/target/release/offbeat` works either way.

</details>

### Publishing releases with auto-update

Releases are built by the **Release** workflow (`.github/workflows/release.yml`): run it from the Actions tab or push a `v*` tag, then publish the draft it creates. Installed copies find new versions through the `latest.json` file attached to each release.

Updates are signed, so you need a signing key once:

1. `npx tauri signer generate -w offbeat.key` creates `offbeat.key` (private, keep it safe and **never commit it**) and `offbeat.key.pub`.
2. Put the contents of `offbeat.key.pub` in `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
3. In the repo, go to **Settings → Secrets and variables → Actions** and add `TAURI_SIGNING_PRIVATE_KEY` (the contents of `offbeat.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. To ship an update, raise `version` in `src-tauri/tauri.conf.json` and `package.json`, run the workflow and publish the release.

For local `npm run tauri build`s, set the same two values as environment variables first.

## Connecting your Spotify account (optional)

Adding playlists **by link** needs no account. To pick from your own playlists (including private ones):

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an app.
2. Add this **Redirect URI**: `http://127.0.0.1:43821/callback`
3. Copy the app's **Client ID** into **Settings → Spotify account** in Offbeat and click **Connect Spotify**.

## Discord Rich Presence (optional)

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications). Its name is what appears after "Listening to", so call it **Offbeat**.
2. Paste its **Application ID** into **Settings → Discord** in Offbeat. To turn it on for everyone using your builds instead, put the ID in `DEFAULT_DISCORD_APP_ID` in `src/discord.ts`.
3. Optional: under **Rich Presence → Art Assets**, upload the app icon named `offbeat` (shown for songs without an online cover), plus `play` and `pause` badges.

## Where your data lives

| What | Where |
|---|---|
| Library, playlists, settings, listening stats, recaps, caches, custom covers | `%AppData%\com.offbeat.player` (Windows) · `~/Library/Application Support/com.offbeat.player` (macOS) · `~/.local/share/com.offbeat.player` (Linux) |
| Music files | The folder you choose on first launch (changeable in Settings) |

To move to another computer, copy both folders and set the music folder in Settings. Paths inside `library.json` are absolute, so songs show as missing until the path matches or you re‑download them. To move just one playlist, use **Export as .zip**.

## Project layout

```
src/                       React + TypeScript frontend
  actions.ts               app actions: playlists, sync, likes, imports, zips
  sync.ts                  sync planning (ignored and hand-added songs are protected)
  sources.ts               Spotify link reader and Web API calls
  downloads.ts             download queue: match → yt-dlp → tags
  player.ts                playback (local files and Discover previews)
  spin.ts / scratch.ts     record spin, hand control and scratch audio
  analysis.ts              tempo (BPM), beat and loudness analysis
  mixes.ts                 Daily Mixes and Discover Weekly
  albums.ts                album pages, full tracklists, artist genres
  stats.ts / recap.ts      listening stats and yearly recaps
  discord.ts               Discord Rich Presence
  updater.ts               checking for and installing new versions
  theme.ts                 colorways
  components/              UI (Home, playlists, record player, recap stories, first-launch setup…)
src-tauri/src/             Rust backend
  spotify.rs               link scraping, PKCE login, API requests
  downloader.rs            YouTube search, match scoring, downloads
  extra.rs                 cover colors, previews, YouTube Music radios
  share.rs                 playlist .zip export and import
  discord.rs               Discord Rich Presence (local IPC)
  tags.rs / importer.rs    metadata, cover art, importing files
  storage.rs / net.rs      app data, caches, HTTP
  tools.rs                 finding, downloading and updating yt-dlp, FFmpeg, Deno
```

## Known limits

- The link reader uses Spotify's public embed page, which can change without notice; very long playlists may come back cut off (the app warns when that seems likely). For playlists you own, the account connection is the reliable path.
- Spotify's API only returns songs for playlists you own or collaborate on; others are added by link.
- Genres for Daily Mixes and recaps come from Apple's public iTunes Search API, and full album tracklists from the same source.
- Downloading from YouTube may be against YouTube's terms of service. Offbeat is meant as a **personal tool** for music you have the right to listen to.

---

<div align="center"><sub>Built with Tauri, React and Rust.</sub></div>
