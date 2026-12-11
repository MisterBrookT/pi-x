import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { transformMath } from "./math.ts";

/** Render `$…$` / `$$…$$` LaTeX as Unicode in the TUI, display only (a markdown transformer; saved text unchanged). */
export default function (pi: ExtensionAPI) {
  pi.registerMarkdownTransformer((markdown) => transformMath(markdown), { messageTypes: ["assistant"] });
}
