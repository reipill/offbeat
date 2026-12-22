<div align="center">

<img src="docs/icon.png" width="112" alt="Offbeat icon" />

# Offbeat

**Your music. Your library. Your rules.**

A desktop music player for the songs you keep, with a record you can scratch<br />and a look you can change down to the stickers.

[![Latest release](https://img.shields.io/github/v/release/reipill/offbeat?label=release&color=e8302a)](https://github.com/reipill/offbeat/releases/latest)
![Platforms](https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-555)
[![MIT license](https://img.shields.io/badge/license-MIT-555)](LICENSE)

**[Download](#download)** · [Features](#features) · [Plugins](#plugins) · [Your devices](#your-devices) · [Build it yourself](#build-it-yourself)

<img src="docs/screenshots/home.jpg" alt="Offbeat's home screen, with Daily Mixes and Discover Weekly" width="100%" />

</div>

## Download

Get the newest version from the **[releases page](https://github.com/reipill/offbeat/releases/latest)**.

| System | File |
|---|---|
| Windows | `-setup.exe` |
| macOS, Apple Silicon (M1 and newer) | `aarch64.dmg` |
| macOS, Intel | `x64.dmg` (not every release has one) |
| Linux, most distros | `.AppImage` |
| Debian, Ubuntu | `.deb` |
| Fedora | `.rpm` |

After that, Offbeat updates itself. To be asked first, turn on **Settings > About > Disable auto-updates**.

**The first time you open it,** your system will probably warn you, because the app isn't signed with a paid certificate:

- **Windows:** click **More info > Run anyway**.
- **macOS:** try to open it once, then go to **System Settings > Privacy & Security** and click **Open Anyway**. On older versions, right-click the app and choose **Open**.
- **Linux:** make the AppImage executable. It comes with its own audio codecs; the `.deb` and `.rpm` use your system's, so [install those](#linux-audio-codecs) if songs don't play.

Offbeat fetches FFmpeg on first launch if you don't have it. The other tools for downloading songs, yt-dlp and Deno, are one click in Settings.

## Features

<img src="docs/screenshots/record-player.jpg" alt="The record player view, with a tonearm and a wave on a music staff" width="100%" />

### Play

- **Record player:** drag or scroll on the vinyl to scratch it. The tonearm follows along, and the wave moves at the song's real tempo.
- **Synced lyrics:** full screen, in the side panel or under the record. If they're wrong, pick a different version.
- **Music videos:** download or import one for any song. It plays in place of the cover, and runs backwards when you scratch.
- **Crossfade:** a plain fade, or a DJ mix that beat-matches songs with similar tempos.
- **Sound:** a 10-band equalizer with presets, and volume normalizing.
- **Mini player:** a small spinning record that stays on top of your other windows.
- **Sleep timer:** the record slows down and the tonearm lifts.

<div align="center"><img src="docs/screenshots/mini-player.jpg" alt="The mini player" width="340" /></div>

### Collect

- **Import** files or whole folders: MP3, M4A, AAC, FLAC, OGG, Opus, WAV, WMA and AIFF. They're copied, so your originals stay as they are.
- **Organize** with playlists and nested folders, and edit any song's details, cover or lyrics.
- **Sync playlists** from [apps you connect](#connected-apps).
- **Share** a playlist or album as a `.zip` that another copy of Offbeat can import.

<table>
  <tr>
    <td width="62%"><img src="docs/screenshots/playlist.jpg" alt="A playlist, with the playing song's credits in the side panel" /></td>
    <td width="38%"><img src="docs/screenshots/edit-details.jpg" alt="Editing a song's title, artists, album, tempo and genre" /></td>
  </tr>
</table>

### Discover

- **How are you feeling?** Click the cupcake on Home and type something like "calm 1960's jazz" for a mix from your own songs.
- **Daily Mixes:** six a day, sorted by genre, mood and decade.
- **Discover Weekly:** new music based on what you play, every Monday or whenever you ask for a new list.
- **Yearly Recap:** your year in songs, artists, albums and genres, told as a story.

### Make it yours

- **Colors:** choose your own, use a preset, or let the app follow the cover of the song that's playing.
- **Playlists:** each one can have its own cover, banner, color and photo album. GIFs work too.
- **Profile:** a page of your own with widgets and music, which you can save as a picture.
- **Stickers:** put them on the record, the player bar and the mini player.
- **Leather:** the background is bound like an old book. You can turn it off.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/mood.jpg" alt="A jazz mix made by How are you feeling?, in a bold comic-book style" /></td>
    <td width="50%"><img src="docs/screenshots/profile.jpg" alt="A profile page with listening stats and favorite songs" /></td>
  </tr>
</table>

## Plugins

Extras you can add from **Settings > Plugins** and switch on or off whenever you like.

<table>
  <tr>
    <td width="50%" valign="top"><img src="plugins/mixtapes/thumb.webp" alt="Mixtapes plugin" /><br /><b>Mixtapes</b><br />Fill both sides of a cassette, decorate it, and export it as a video.</td>
    <td width="50%" valign="top"><img src="plugins/rare-pressings/thumb.webp" alt="Rare Pressings plugin" /><br /><b>Rare Pressings</b><br />The more you play something, the rarer its record, from Coal to Platinum.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="plugins/cover-wear/thumb.webp" alt="Cover Wear plugin" /><br /><b>Cover Wear</b><br />Covers get scuffed as you play them, and dusty when you don't. Repair them by hand.</td>
    <td width="50%" valign="top"><img src="plugins/japanese-dictionary/thumb.webp" alt="Japanese Dictionary plugin" /><br /><b>Japanese Dictionary</b><br />Type "omoide" and find 思い出.</td>
  </tr>
</table>

**Make your own:** choose **Add > Make a new one** in the app for a working example, or read the [plugin guide](src-tauri/src/plugin-template/README.md). There's nothing to install or build.

> [!WARNING]
> Plugins you add from GitHub or a folder aren't checked by anyone. They can do everything Offbeat can, including seeing your files and going online, so only add ones from people you trust.

## Your devices

**Between computers:** pair them with a 6-digit code in **Settings > Devices**. Playlists, folders, song details and your profile stay the same on each one, and your Recap adds up listening from all of them. Songs only download when you click them, or you can send a whole playlist over your own network.

**To an iPhone or iPad:** Offbeat can send playlists and songs to the foobar2000 app over Wi-Fi. **How to connect an iPhone to Offbeat**, on the same page, walks you through it.

<details>
<summary><b>How syncing connects, and how much data it uses</b></summary>

<br />

Computers connect directly to each other with [iroh](https://iroh.computer), over encrypted connections. If a direct connection isn't possible, the data goes through iroh's public relays, still end-to-end encrypted. Offbeat never opens ports on your router, and only paired devices are let in.

The pairing code itself is never sent over the network (it uses SPAKE2), and three wrong codes end the attempt.

Only changes are sent. Internet syncing pauses on metered connections, and you can set a monthly limit or choose **Local network only**, which uses no relays or internet at all.

</details>

## Connected apps

**Playlists:** to sync your private playlists from another service, open **Settings > Connected Apps**. You'll need to create a free developer app with that service:

1. Create an app on the service's developer dashboard.
2. Add this redirect URI to it: `http://127.0.0.1:43821/callback`
3. Paste the app's Client ID into Offbeat and connect.

**Discord:** Offbeat can show what you're listening to on your profile. There's nothing to set up, and you can turn it off in **Settings > Playback**.

## Your data

Your music and library stay on your computer. Offbeat goes online for things like lyrics, artist info, new music, downloads, updates and syncing. **Settings > Saved data** shows what's stored and lets you clear it.

| | Where |
|---|---|
| **Music** | The folder you chose on first launch |
| **Everything else, on Windows** | `%AppData%\com.offbeat.player` |
| **On macOS** | `~/Library/Application Support/com.offbeat.player` |
| **On Linux** | `~/.local/share/com.offbeat.player` |

To move to a new computer, copy both folders and set the music folder in Settings. Songs show as missing if their path is different on the new computer.

## Good to know

- Importing a playlist by link can stop working if the website it comes from changes.
- Connected apps may only share the songs of playlists you own or collaborate on.
- Offbeat is a **personal tool** for music you have the right to listen to. yt-dlp is there to make downloading music you own more convenient.

## Build it yourself

You need [Node.js](https://nodejs.org) 20.19 or newer, [Rust](https://rustup.rs) (stable) and [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
git clone https://github.com/reipill/offbeat.git
cd offbeat
npm install
npm run tauri dev
```

The first run compiles the Rust side, which takes a few minutes. For an installer, run this on the system it's for:

```bash
npm run tauri build -- --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

It ends up in `src-tauri/target/release/bundle/`. The `--config` part skips the update files, which need the project's private signing key.

<details>
<summary><b>Debian and Ubuntu packages</b></summary>

```bash
sudo apt install build-essential curl wget file libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libayatana-appindicator3-dev
```

</details>

<details>
<summary><b>Arch packages</b></summary>

```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 curl wget file openssl appmenu-gtk-module libappindicator-gtk3 librsvg xdotool rustup nodejs npm fuse2
rustup default stable
```

If the AppImage step fails while stripping files, put `NO_STRIP=true` in front of the build command. The plain program at `src-tauri/target/release/offbeat` works either way.

</details>

<details id="linux-audio-codecs">
<summary><b>Linux audio codecs</b></summary>

```bash
# Debian, Ubuntu
sudo apt install gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav

# Arch
sudo pacman -S gst-plugins-good gst-plugins-bad gst-libav
```

</details>

<details>
<summary><b>Publishing a release</b></summary>

<br />

```bash
npm run version:set patch   # or minor, major, or an exact version
```

Commit and push to `main`. The [Release workflow](.github/workflows/release.yml) builds every platform and publishes the release once they've all finished. Installed copies pick it up from there.

Plugins are published separately, without a new version of the app: see [plugins/README.md](plugins/README.md).

**In a fork,** updates need your own signing key:

1. Run `npx tauri signer generate -w offbeat.key`. Keep `offbeat.key` safe and never commit it.
2. In `src-tauri/tauri.conf.json`, put the contents of `offbeat.key.pub` in `plugins.updater.pubkey`, and point `endpoints` at your repository.
3. Add `TAURI_SIGNING_PRIVATE_KEY` (the contents of `offbeat.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` to the repository's Actions secrets.

</details>

---

<div align="center">
<sub>Built with Tauri, React and Rust, with AI assistance. <a href="LICENSE">MIT license</a>.</sub>
</div>
