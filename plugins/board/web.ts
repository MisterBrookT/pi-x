// The board on the new page (docs/page-plugins.md in the base): its tab kind joins after the frame's app script, so
// tabKind, api, ui, tabs and sendInput exist; perfect-freehand comes first as the global `freehand`.
import type { WebPieces } from "../shared/hub-plugin.ts";
import freehand from "./web/freehand.ts";
import board from "./web/board.ts";
import style from "./web/style.ts";

export const web: WebPieces = {
	css: [{ feature: "board", file: "board/web/style.ts", after: "term/style/10-term.ts", text: style }],
	js: [
		{ feature: "board", file: "board/web/freehand.ts", after: "term/script/07-app.ts", text: freehand },
		{ feature: "board", file: "board/web/board.ts", after: "term/script/07-app.ts", text: board },
	],
};
