<div align="center">

<img src="docs/icon.png" width="112" alt="Offbeat icon" />

# Offbeat

**Your music. Your library. Your rules.**

Offbeat is a personal music library and desktop player built around local listening, customization, and ownership.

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
- [External Integrations](#external-integrations-optional)
- [Discord Rich Presence](#discord-rich-presence-optional)
- [Where your data lives](#where-your-data-lives)
- [Known limits](#known-limits)

## Features

### Your personal library
- **Local music collection**: Import individual audio files or entire folders.
- **Automatic metadata**: Read existing tags and embedded cover artwork.
- **Playlist organization**: Create, rename, customize, and organize your playlists.
- **Nested folders**: Arrange playlists and folders through drag-and-drop.
- **Liked Songs**: Keep your favorite tracks in one place.
- **Playlist portability**: Export and import playlists as well as their music files between Offbeat installations.

### Playback
- **Record player view**: An interactive vinyl-inspired player with a spinning record, animated tonearm, and audio visualization.
- **Scratch the record**: Manipulate playback speed or direction by dragging or scrolling over the record.
- **Synced lyrics**: View lyrics in full-screen or in the Now Playing panel, synced via customizable online sources.
- **Now Playing**: Access lyrics, artist information, credits, and your playback queue in a single bar.
- **Mini player**: A small always-on-top window with a spinning record (or the song's music video).
- **Sleep timer**: Stop after a while or at the end of the song. The record slows down and the tonearm lifts.
- **Music videos**: Right-click a song to download or import its video. It plays in place of the cover, full screen, in the mini player and behind the record, and runs backwards when you scratch.
- **Quick search**: Use (`Ctrl+K`) to find and play tracks in your collection.
- **Discord Rich Presence**: Share what you're listening to with your friends, utilizing user-connected Discord apps.

### Discover your music
- **How are you feeling?**: Click the cupcake on Home and type a mood, genre, tempo or decade ("calm 1960's jazz") for an instant mix from your own songs.
- **Daily Mixes**: Explore six automatically generated mixes from your own collection.
- **Discover Weekly**: Discover new music based on your listening habits, refresh on demand.
- **Recently played**: Return to music you've enjoyed recently.
- **Album pages**: Explore albums and their tracklists.
- **Yearly Recap**: Revisit your listening year through stories covering your most played songs, artists, albums, genres, and other statistics.

### Make it yours
- **Custom colors**: Choose your own primary, secondary, and accent colors, or use a preset.
- **Colors from the song cover** (optional): The app takes its colors from what's playing, and goes back to yours when nothing is.
- **Leather binding**: A leather texture on the background, on by default (turn it off for the plain look).
- **Personalized Playlists**: Customize playlist names, descriptions, artwork, and colors.
- **Your profile**: A page with your picture, banner, background, music and widgets. GIFs work everywhere, and it saves as a landscape or portrait image.
- **Mixtapes**: Fill two sides of a cassette, write on the label, add stickers, and export it as a video.
- **Stickers**: Stick built-in or imported stickers on the record, the player bar and the mini player.
- **Cover wear**: Playlist and album covers wear with listening, and can be repaired by hand. Can be turned off.
- **Custom title bar**: Match the application window to your chosen theme.
- **Automatic Updates**: Keep Offbeat up to date with its built-in updater.

### Integrations
- **Playlist imports**: Bring existing playlist organization into your local library through supported import methods.
- **External metadata**: Enrich your collection with additional album, artist, and track information.

### Your devices
- **Device sync**: Pair your computers (Windows and Mac) with a 6-digit code. Playlists, folders, banners, Spotify links, song info, cover wear and your profile sync; songs show as not downloaded until you click download.
- **Combined Recap**: Listening on every device adds up, without double counting.
- **Send songs**: Right-click a playlist to send its downloaded songs to another device on the same network, with a progress bar. Songs the other device already has are skipped.
- **Light on data**: No background polling, only changes are sent, "local network only" mode, automatic pause on metered connections, and an optional monthly limit. See Settings > Devices for this month's usage.

### Privacy and storage
- **Local-first**: Your music files remain on your computer. Offbeat uses them for local playback, library organization, and metadata management.
- **Transparent storage**: View cached data of every category, listening history, and application storage all through settings.
- **Manageable cache**: Inspect storage usage and clear individual categories of cached data.
- **Data-usage policy**: Offbeat does not send listening statistics, such as genres or minutes listened, to third-party integrations.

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

**To use the app**: Nothing extra. Optional tools can be later installed seamlessly in the settings menu. If said tools are already on your PC, it will automatically use the pre-installed ones. On Linux, also install GStreamer's codecs (see [Linux](#building-the-app)) so M4A and Opus play.

**Building**: [Node.js](https://nodejs.org) 20+, [Rust](https://rustup.rs) (stable), and your OS's build tools: on Windows, "Desktop development with C++" from the Visual Studio Build Tools (WebView2 ships with Windows 11); on macOS, `xcode-select --install`; on Linux, see [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/).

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

## External integrations (optional)

Syncing with certain external apps allows you to view your already-made playlists in offbeat. Further instructions are expressed in the settings panel.

1. Go to the App Developer Dashboard of said external source and create an app.
2. Add this **Redirect URI**: `http://127.0.0.1:43821/callback`
3. Copy the app's **Client ID** into **Settings → External App Account** in Offbeat and click **Connect App**.

## Discord Rich Presence (optional)

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications). Its name is what appears after "Listening to", so call it **Offbeat**.
2. Paste its **Application ID** into **Settings → Discord** in Offbeat. To turn it on for everyone using your builds instead, put the ID in `DEFAULT_DISCORD_APP_ID` in `src/discord.ts`.
3. Optional: under **Rich Presence → Art Assets**, upload the app icon named `offbeat` (shown for songs without an online cover), plus `play` and `pause` badges.

## Where your data lives

| What | Where |
|---|---|
| Library, playlists, settings, listening stats, recaps, caches, custom covers | `%AppData%\com.offbeat.player` (Windows) · `~/Library/Application Support/com.offbeat.player` (macOS) · `~/.local/share/com.offbeat.player` (Linux) |
| Music files | The folder you choose on first launch (changeable in Settings) |
| Device sync (this device's key, synced data, playlist pictures) | `devsync` inside the app-data folder. Leaving the group in Settings > Devices forgets the synced data. |

To move to another computer, copy both folders and set the music folder in Settings. Paths inside `library.json` are absolute, so songs show as missing until the path matches or you re‑download them. To move just one playlist, use **Export as .zip**.

## Device sync: how it connects

Devices connect directly to each other with [iroh](https://iroh.computer) (encrypted QUIC, authenticated by each device's key). When a direct connection isn't possible, traffic goes through n0's public relays, still end-to-end encrypted. Only paired devices are accepted; anything else is turned away right after the encrypted handshake. Offbeat never opens router ports (no UPnP). With **Local network only** on, there are no relays and no internet lookups at all.

Pairing uses SPAKE2: the code is never sent over the network, and a wrong code gives an attacker nothing to try offline. The device that's already set up allows 3 wrong codes per pairing window.

## Known limits

- The link reading function for importing playlists may break if the source website updates their embed.
- External integrations' APIs may only return songs for playlists you own or collaborate on.
- Genres for Daily Mixes and recaps come from Apple's public iTunes Search API, and full album tracklists from the same source.
- Offbeat is meant as a **personal tool** for music you have the right to listen to. The use of yt-dlp is strictly for the convenience of downloading user-owned music more efficiently.

---

<div align="center"><sub>Built with Tauri, React and Rust.</sub></div>

<div align="center"><sub>This app is built with AI assistance.</sub></div>
