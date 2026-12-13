// brook's sidebar config (base docs/page-plugins.md, Sidebar config): one piece after the base's shared sidebar model, so it
// joins today's page and the new page alike.
import type { WebPieces } from "../core/hub-plugin.ts";
import agents from "./web/agents.ts";

export const web: WebPieces = {
	css: [],
	js: [{ feature: "sidebar", file: "sidebar/web/agents.ts", after: "core/js/07-side-model.ts", text: agents }],
};
