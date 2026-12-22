# Plugins

Everything in **Settings > Plugins** lives here. None of it is part of the app: each plugin is
published on GitHub on its own, and Offbeat downloads it when someone clicks **Get**.

| File | What it is |
| --- | --- |
| `<id>/plugin.json` | Name, tagline (one line), about (shown when the card is opened), version |
| `<id>/thumb.webp` | The picture on the card, 16:9 |
| `<id>/index.ts` | What the plugin gives the app (see `Plugs` in `src/pluginApi.ts`) |
| `<id>/style.css` | Its styles (optional) |

Plugins other people make are something else: they're added in the app with **Add**, from their own
GitHub repository or a folder. How to make one is in `src-tauri/src/plugin-template/README.md`,
which **Add > Make a new one** also puts in the new plugin's folder.

## Changing a plugin

1. Edit it. With `npm run tauri dev`, plugins come from this folder instead of GitHub: an installed
   one is swapped for the new version a few seconds after the app starts (Ctrl+R reloads the app).
2. Raise its `version` in `plugin.json`.
3. Commit and push to main. The **Plugins** workflow publishes it, and everyone who has it gets it
   the next time they open Offbeat. This doesn't need a new version of the app.

## Adding one

Make a folder with the files above, and describe what it offers in `Plugs` in `src/pluginApi.ts`.
The app shows it through `src/components/Plugged.tsx`. A plugin can only use the app's modules that
are listed in `src/pluginHost.ts`.

## When a change to the app breaks plugins

Raise `PLUGIN_API` in `src/pluginApi.ts` in the same push. People on older versions of Offbeat then
keep the plugins that work with theirs.

## How it's published

The workflow puts the files on a release called `plugins`. It's marked as a pre-release because
Offbeat looks for its own updates in the *latest* release: **don't mark it as latest.** The list of
plugins is signed with the same key as the app's updates (`TAURI_SIGNING_PRIVATE_KEY`), and it holds
a fingerprint of every file, so Offbeat refuses anything that wasn't published from here.
