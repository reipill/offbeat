# Making a plugin for Offbeat

A plugin is a folder with these files. There's nothing to install or build.

| File | |
| --- | --- |
| `plugin.json` | `id`, `name`, `version`, `tagline`, `about`, `author`, and `"offbeat": 1` (the version of this guide) |
| `plugin.js` | The code: a JavaScript module whose default export is a function that gets `offbeat` |
| `style.css` | Optional. Styles for the whole app while the plugin is on |
| `thumb.png` | Optional. The picture on the card, 16:9 (`.webp`, `.jpg` and `.gif` work too) |

Other files next to them come along too, up to 50 MB in total. Folders inside don't. File names can
only have lowercase letters, digits, `-`, `_` and `.`.

## Trying it

**Settings > Plugins > Add > From a folder** and pick the folder. After changing something, press
**Reload** on the plugin's card.

## Sharing it

Put the folder on GitHub (public) with `plugin.json` at the top. Others add it with
**Settings > Plugins > Add > From GitHub** and the repository's link. A link to a folder inside a
repository works as well. They get a new version when they press **Update** on its card.

## What `offbeat` can do

Songs look like `{ id, title, artists, album, year, cover, seconds, downloaded, file }`.

| | |
| --- | --- |
| `on("song", fn)` | Another song starts: `fn(song)`, or `fn(null)` when playing stops |
| `on("playing", fn)` | Playing or paused: `fn(true / false)` |
| `on("time", fn)` | About four times a second while playing: `fn(seconds)` |
| `on("library", fn)` | Songs or playlists changed |
| `player.song()`, `.playing()`, `.time()`, `.length()`, `.queue()` | What's going on now |
| `player.play(ids)`, `.toggle()`, `.next()`, `.previous()`, `.seek(seconds)`, `.volume(0 to 1)`, `.addToQueue(ids)` | |
| `library.songs()`, `.song(id)`, `.playlists()` | Playlists look like `{ id, name, cover, songs }`, with song ids |
| `library.createPlaylist(name, ids)` | |
| `addPage({ title, icon, show(el) })` | A page in the sidebar |
| `addPlayerButton({ icon, label, onClick })` | Next to the volume |
| `addSongMenu(songs => item)` | In the right-click menu of songs. An item is `{ label, icon, onClick }`. Return a list for several, or nothing |
| `addSettings(show)` | Settings on its card: `show(el)` |
| `openPage()` | Opens its first page |
| `toast(text)` | A short message at the bottom |
| `ask({ title, body, yes, no })` | A question. Gives `true` or `false`, with `await` |
| `storage.get(key, fallback)`, `.set(key, value)` | Remembered between starts |
| `fetchText(url)`, `fetchJson(url)` | Reads a web address, without the limits web pages have |
| `file(name)`, `fileUrl(name)` | Another file of the plugin: its contents, or an address for pictures and sounds. With `await` |
| `icons` | The names of the icons you can use |
| `React` | For pages in React: `addPage({ title, icon, component })` |
| `modules` | Offbeat's own code. It can do everything, but it changes between versions |

Every `on...` and `add...` gives back a function that undoes it. When the plugin is switched off,
all of them are undone on their own.

A plugin that breaks is switched off, and one that stops Offbeat from starting is off the next time
it opens.
