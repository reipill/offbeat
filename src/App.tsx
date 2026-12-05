import { useEffect, useState } from "react";
import { init } from "./actions";
import { errText } from "./api";
import { ContextMenu, PromptDialog, Toasts, Tooltips } from "./components/common";
import { AlbumView, DiscoverView, FolderView, LibraryView, MixView } from "./components/Collections";
import { RecapStories } from "./components/RecapStories";
import { RecordView } from "./components/RecordView";
import { TopSearch } from "./components/TopSearch";
import { Titlebar } from "./components/Titlebar";
import { ToolSetup } from "./components/ToolSetup";
import { UpdateBanner } from "./components/UpdateBanner";
import { Tutorial } from "./components/Tutorial";
import { PhotoAlbumView } from "./components/PhotoAlbum";
import { Dialogs } from "./components/Dialogs";
import { PairRequestDialog, TransferPanel } from "./components/Devices";
import { HomeView } from "./components/HomeView";
import { ArtistView } from "./components/ArtistView";
import { PlayerBar } from "./components/PlayerBar";
import { AllSongsView, PlaylistView, RecentView } from "./components/PlaylistView";
import { SettingsView, pickMusicDir } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { LyricsView } from "./components/LyricsView";
import { RightPanel } from "./components/RightPanel";
import { Icon } from "./icons";
import { toggle } from "./player";
import { goBack, useStore } from "./store";

function MainView() {
  const view = useStore((s) => s.view);
  switch (view.kind) {
    case "home":
      return <HomeView />;
    case "all":
      return <AllSongsView />;
    case "recent":
      return <RecentView />;
    case "artist":
      return <ArtistView key={view.name} name={view.name} />;
    case "playlist":
      return <PlaylistView key={view.id} id={view.id} />;
    case "album":
      return <AlbumView key={view.key} albumKey={view.key} />;
    case "library":
      return <LibraryView />;
    case "folder":
      return <FolderView key={view.id} id={view.id} />;
    case "discover":
      return <DiscoverView />;
    case "mix":
      return <MixView key={view.index} index={view.index} />;
    case "lyrics":
      return <LyricsView />;
    case "settings":
      return <SettingsView />;
  }
}

function Onboarding() {
  const suggested = useStore((s) => s.paths?.suggestedMusicDir);
  return (
    <div className="onboarding">
      <div className="onboarding-card">
        <div className="onboarding-icon">
          <Icon name="folder" size={36} />
        </div>
        <h1>Where should your music go?</h1>
        <p>Pick a folder for downloaded songs. Your library and settings are stored separately in the app's data folder, so you can change this later in Settings.</p>
        <button className="btn primary large" onClick={() => pickMusicDir(suggested)}>
          Choose folder
        </button>
        {suggested && <small>Suggested: {suggested}</small>}
      </div>
    </div>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const musicDir = useStore((s) => s.settings.musicDir);
  const toolsMissing = useStore((s) => s.toolsMissing);
  const history = useStore((s) => s.history);
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.settings.rightPanel);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => setScrolled(false), [view]);
  const [fatal, setFatal] = useState<string | null>(null);

  useEffect(() => {
    init().catch((e) => setFatal(errText(e)));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (useStore.getState().recapOpen || useStore.getState().tutorialOpen) return;
      if (e.code === "Space") {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const framed = (body: React.ReactNode) => (
    <div className="window">
      <Titlebar />
      <div className="window-body">{body}</div>
    </div>
  );
  if (fatal) return framed(<div className="fatal">Offbeat couldn't start: {fatal}</div>);
  if (!ready) return framed(<div className="splash"><Icon name="spinner" size={32} /></div>);
  if (toolsMissing && toolsMissing.length) return framed(<ToolSetup />);
  if (!musicDir) return framed(<Onboarding />);

  return (
    framed(
    <div className={`app ${panel !== "none" ? "with-right" : ""}`} onContextMenu={(e) => e.preventDefault()}>
      <Sidebar />
      <main className="panel main-panel">
        <div className={`main-topbar ${scrolled ? "scrolled" : ""}`}>
          <button className="round-btn" onClick={goBack} disabled={!history.length} aria-label="Back" title="Go back">
            <Icon name="chevronLeft" size={20} />
          </button>
          <TopSearch />
        </div>
        <div
          className="main-scroll"
          key={JSON.stringify(view)}
          onScroll={(e) => setScrolled((e.target as HTMLElement).scrollTop > 40)}
        >
          <MainView />
        </div>
      </main>
      <RightPanel />
      <PlayerBar />
      <Dialogs />
      <PromptDialog />
      <PairRequestDialog />
      <TransferPanel />
      <RecordView />
      <PhotoAlbumView />
      <RecapStories />
      <ContextMenu />
      <UpdateBanner />
      <Tutorial />
      <Toasts />
      <Tooltips />
    </div>
    )
  );
}
