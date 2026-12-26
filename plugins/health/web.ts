// The health plugin's phone-page piece: the footer's evening moon (the base draws the footer notices as text,
// footer/js/24-footer.ts piFooterHtml; this wraps it so the moon carries the tooltip "evening").
import type { WebPieces } from "../shared/hub-plugin.ts";
import moon from "./web/moon.ts";

export const web: WebPieces = {
	css: [],
	js: [
		{ feature: "footer", file: "health/web/moon.ts", after: "core/js/22-send.ts", text: moon },
	],
};
