// A working example: a page, a player button, a song menu item and a setting.
// Change it, then press Reload on its card in Settings > Plugins. README.md lists everything.

export default function (offbeat) {
  // Remembered between starts.
  let played = offbeat.storage.get("played", 0);

  offbeat.on("song", (song) => {
    if (!song) return;
    played++;
    offbeat.storage.set("played", played);
  });

  // A page in the sidebar. Fill `el` with anything.
  offbeat.addPage({
    title: "NEW_NAME",
    icon: "sparkle",
    show(el) {
      const title = document.createElement("h1");
      title.textContent = "Hello from NEW_NAME";
      const text = document.createElement("p");
      const update = () => {
        const song = offbeat.player.song();
        text.textContent = `${played} songs started. ${song ? `Now playing: ${song.title}` : "Nothing is playing."}`;
      };
      const button = document.createElement("button");
      button.className = "btn primary";
      button.textContent = "Play something random";
      button.onclick = () => {
        const songs = offbeat.library.songs().filter((s) => s.downloaded);
        if (songs.length) offbeat.player.play([songs[Math.floor(Math.random() * songs.length)].id]);
      };
      el.className = "my-page";
      el.append(title, text, button);
      update();
      // What you return runs when the page is left.
      return offbeat.on("song", update);
    },
  });

  // A button next to the volume.
  offbeat.addPlayerButton({
    icon: "heart",
    label: "Say what's playing",
    onClick: () => offbeat.toast(offbeat.player.song()?.title ?? "Nothing is playing"),
  });

  // In the right-click menu of songs.
  offbeat.addSongMenu((songs) => ({
    label: songs.length === 1 ? "Copy title" : `Copy ${songs.length} titles`,
    icon: "copy",
    onClick: () => navigator.clipboard.writeText(songs.map((s) => `${s.artists.join(", ")} - ${s.title}`).join("\n")),
  }));

  // On its card in Settings > Plugins.
  offbeat.addSettings((el) => {
    const reset = document.createElement("button");
    reset.className = "btn outline small";
    reset.textContent = "Start counting again";
    reset.onclick = () => {
      played = 0;
      offbeat.storage.set("played", 0);
      offbeat.toast("Back to 0");
    };
    el.append(reset);
  });

  // What you return here runs when the plugin is switched off. Everything added above
  // is taken away on its own.
  return () => {};
}
