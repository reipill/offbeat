import { MixtapesView, MixtapeView, PluginPage, RepairView } from "./components/Plugged";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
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
import { HomeView, ShelfView } from "./components/HomeView";
import { ArtistView } from "./components/ArtistView";
import { PlayerBar } from "./components/PlayerBar";
import { AllSongsView, PlaylistView, RecentView } from "./components/PlaylistView";
import { SettingsView, pickMusicDir } from "./components/SettingsView";
import { Sidebar } from "./components/Sidebar";
import { LyricsView } from "./components/LyricsView";
import { RightPanel } from "./components/RightPanel";
import { Icon } from "./icons";
import { toggle } from "./player";
import { redo, undo } from "./undo";
import { goBack, useStore } from "./store";
import type { View } from "./types";
import { AvatarButton } from "./components/Avatar";
import { VideoView } from "./components/SongVideo";

// Pages with a lot of their own code (drawing, video, pictures) are loaded when they're first
// opened, or while the app is idle a little after it starts, so starting up doesn't wait for them.
const pages = {
  mood: () => import("./components/MoodView"),
  profile: () => import("./components/ProfileView"),
};
const MoodView = lazy(() => pages.mood().then((m) => ({ default: m.MoodView })));
const ProfileView = lazy(() => pages.profile().then((m) => ({ default: m.ProfileView })));

function MainView({ view }: { view: View }) {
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
      return null; // shown as a sheet over the page (LyricsSheet)
    case "mood":
      return <MoodView key={view.ask ? "ask" : "mix"} ask={view.ask} />;
    case "shelf":
      return <ShelfView key={view.id} id={view.id} />;
    case "plugin":
      return <PluginPage key={`${view.id}/${view.page}`} id={view.id} page={view.page} />;
    case "mixtapes":
      return <MixtapesView />;
    case "mixtape":
      return <MixtapeView key={view.id} id={view.id} />;
    case "profile":
      return <ProfileView />;
    case "settings":
      return <SettingsView />;
  }
}

/** Lyrics slide up over the page and back down again; the page underneath stays as it was. */
function LyricsSheet({ open, onScroll }: { open: boolean; onScroll: (scrolled: boolean) => void }) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) return setShown(true);
    const id = window.setTimeout(() => setShown(false), 420);
    return () => window.clearTimeout(id);
  }, [open]);
  if (!open && !shown) return null;
  return (
    <div className={`lyrics-sheet ${open ? "" : "closing"}`} onScroll={(e) => onScroll(e.currentTarget.scrollTop > 40)}>
      <LyricsView />
    </div>
  );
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
  useEffect(() => {
    const id = window.setTimeout(() => Object.values(pages).forEach((load) => void load().catch(() => {})), 4000);
    return () => window.clearTimeout(id);
  }, []);
  const ready = useStore((s) => s.ready);
  const musicDir = useStore((s) => s.settings.musicDir);
  const toolsMissing = useStore((s) => s.toolsMissing);
  const history = useStore((s) => s.history);
  const view = useStore((s) => s.view);
  const panel = useStore((s) => s.settings.rightPanel);
  // The page under the lyrics: the last one that wasn't lyrics.
  const last = useRef<View>({ kind: "home" });
  if (view.kind !== "lyrics") last.current = view;
  const under = last.current;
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
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
        const s = useStore.getState();
        if (s.dialog || s.prompt || s.repair) return;
        e.preventDefault();
        if (key === "y" || e.shiftKey) redo();
        else undo();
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
          <AvatarButton />
        </div>
        <div
          className="main-scroll"
          key={JSON.stringify(under)}
          onScroll={(e) => setScrolled((e.target as HTMLElement).scrollTop > 40)}
        >
          <Suspense fallback={null}>
            <MainView view={under} />
          </Suspense>
        </div>
        <LyricsSheet open={view.kind === "lyrics"} onScroll={setScrolled} />
      </main>
      <RightPanel />
      <PlayerBar />
      <Dialogs />
      <PromptDialog />
      <PairRequestDialog />
      <TransferPanel />
      <RecordView />
      <PhotoAlbumView />
      <VideoView />
      <RepairView />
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
