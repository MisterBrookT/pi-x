// The health plugin's phone-page pieces: the footer's evening moon (the base draws the footer notices as text,
// footer/js/24-footer.ts piFooterHtml; this wraps it so the moon carries the tooltip "evening"), and the Health tab kind
// (brook 12-19: the /health views on the page, from the + menu).
import type { WebPieces } from "../shared/hub-plugin.ts";
import moon from "./web/moon.ts";
import health, { style } from "./web/view.ts";

export const web: WebPieces = {
	css: [{ feature: "health", file: "health/web/view.ts", after: "term/style/10-term.ts", text: style }],
	js: [
		{ feature: "footer", file: "health/web/moon.ts", after: "core/js/22-send.ts", text: moon },
		{ feature: "health", file: "health/web/view.ts", after: "term/script/07-app.ts", text: health },
	],
};
