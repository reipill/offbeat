import type { PluginEntry } from "../../src/pluginApi";
import { DustLayer, DustPage } from "./Dust";
import { keepDust } from "./dusty";
import { Dev, Options } from "./Settings";
import { RepairButton, RepairView, WearLayer } from "./Wear";

const entry: PluginEntry<"cover-wear"> = () => ({ WearLayer, RepairButton, RepairView, DustLayer, DustPage, keepDust, Options, Dev });
export default entry;
