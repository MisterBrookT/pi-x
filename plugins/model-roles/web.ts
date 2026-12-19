// The model-roles plugin on the phone page (core/hub-plugin.ts WebPieces): the roles tab joins the base model sheet right
// after core/js/27-model.ts (showModel, renderModel and the sheet exist then); its style after the sheet style.
import type { WebPieces } from "../core/hub-plugin.ts";
import rolesTab from "./web/roles-tab.ts";
import style from "./web/style.ts";

export const web: WebPieces = {
	css: [{ feature: "core", file: "model-roles/web/style.ts", after: "core/css/10-sheets.ts", text: style }],
	js: [{ feature: "core", file: "model-roles/web/roles-tab.ts", after: "core/js/27-model.ts", text: rolesTab }],
};
