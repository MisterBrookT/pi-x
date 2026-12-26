// The canvas on the page: an inspector section, after the base's inspector so inspSection and its hooks exist;
// perfect-freehand comes first as the global `freehand`.
import type { WebPieces } from "../shared/hub-plugin.ts";
import freehand from "./web/freehand.ts";
import board from "./web/board.ts";
import style from "./web/style.ts";

export const web: WebPieces = {
	css: [{ feature: "board", file: "board/web/style.ts", after: "features/workspace/css/36-workspace.ts", text: style }],
	js: [
		{ feature: "board", file: "board/web/freehand.ts", after: "features/workspace/js/36f-info.ts", text: freehand },
		{ feature: "board", file: "board/web/board.ts", after: "features/workspace/js/36f-info.ts", text: board },
	],
};
