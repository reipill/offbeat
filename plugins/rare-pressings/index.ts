import type { PluginEntry } from "../../src/pluginApi";
import { Dev } from "./Dev";
import { ListBadge, LookButton, PressedVinyl, prepareVinyl, SongBadge } from "./Pressing";
import { PressingDialog } from "./PressingDialog";
import { initPressings } from "./tiers";

const entry: PluginEntry<"rare-pressings"> = () => ({ SongBadge, ListBadge, PressingDialog, PressedVinyl, LookButton, prepareVinyl, Dev, start: initPressings });
export default entry;
