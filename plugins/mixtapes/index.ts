import type { PluginEntry } from "../../src/pluginApi";
import { MixtapesView, MixtapeView } from "./Mixtapes";
import { createMixtape } from "./tapes";

const entry: PluginEntry<"mixtapes"> = () => ({ MixtapesView, MixtapeView, createMixtape });
export default entry;
