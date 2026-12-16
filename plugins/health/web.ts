// The footer's evening moon on the phone page: the base draws the footer notices as text (footer/js/24-footer.ts
// piFooterHtml); this piece wraps that function so the moon carries the tooltip "evening".
import type { WebPieces } from "../core/hub-plugin.ts";
import moon from "./web/moon.ts";

export const web: WebPieces = {
	css: [],
	js: [{ feature: "footer", file: "health/web/moon.ts", after: "core/js/22-send.ts", text: moon }],
};
