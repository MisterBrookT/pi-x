// brook 12-10 (repo split, PR 2): 4u's /strip pieces (the strip at rest, its max width) with their /strip preview, and
// its keys and its row above the input (right after the todo list), registered with the base registries
// (shared/strip-registry.ts, shared/keymap.ts, core/widget-order.ts) when the foryou plugin loads.
import { registerStripPieces, STRIP_WIDTHS, stripValue, stripWidth } from "../shared/strip-registry.ts";
import { capWidth, wordCut } from "../shared/strip-render.ts";
import { registerKeys } from "../shared/keymap.ts";
import { registerWidgetSlot } from "../core/widget-order.ts";
import "./message-kind.ts";

const SAMPLE = [
	{ text: "Ming  can you check the eval numbers before the group meeting", fresh: true },
	{ text: "Kestrel review draft is ready for a look", fresh: false },
];
registerStripPieces([
	{ id: "foryou", label: "4u strip", group: "attention", values: ["off", "when new", "always"], lean: "when new", full: "always" },
	{ id: "foryou.width", label: "4u max width", group: "attention", values: STRIP_WIDTHS, lean: "80", full: "full" },
], width => {
	const mode = stripValue("foryou"), rows = mode === "off" ? [] : SAMPLE.filter(r => mode === "always" || r.fresh);
	return rows.length ? ["─".repeat(width), ...rows.map(r => wordCut(r.text, capWidth(width, stripWidth("foryou"))))] : [];
});
registerKeys([
	{ key: "down", context: "empty-input", owner: "foryou", does: "focus the 4u strip's first item (brook 11-10: more frequent than subagents)" },
	{ key: "super+shift+y", context: "global", owner: "foryou", does: "open 4u: the waiting card, else the list" },
	{ key: "ctrl+\\", context: "global", owner: "foryou", does: "fold or unfold the 4u strip" },
]);
registerWidgetSlot({ key: "foryou-live", kind: "foryou" }, "phi-todo");
