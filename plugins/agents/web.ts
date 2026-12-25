// The agents plugin on the phone page (core/hub-plugin.ts WebPieces): "Run workflow…" joins the keymap right after the
// shared keymap table, so it shows in the command palette and Settings > Keyboard on both pages.
import type { WebPieces } from "../shared/hub-plugin.ts";
import runWorkflow from "./web/run-workflow.ts";

export const web: WebPieces = {
	css: [],
	js: [{ feature: "core", file: "agents/web/run-workflow.ts", after: "core/js/14-keymap.ts", text: runWorkflow }],
};
