/**
 * /strip (brook 2026-11-22, was /footer): a live preview of the whole strip at the top, then a preset row and every
 * piece by group. Enter cycles a knob; the preview re-renders at once with the real renderers and sample data.
 * No decorative glyphs (brook: "remove ai slop like dot"): the cursor is "> ", the hint is plain words.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { STRIP_GROUPS, STRIP_PIECES, applyStripPreset, setStripValue, stripPreviewer, stripOn, stripPreset, stripValue } from "../shared/strip-registry.ts";
import { workLine } from "../shared/strip-render.ts";
import { cacheHitPart, formatTokens } from "./footer.ts";

type Theme = { fg: (c: string, t: string) => string; bold: (t: string) => string };
/** @public used by tests via jiti */
export const STRIP_HINT = "up/down move  enter change  esc close";


/** The sample strip in its fixed order: work lines, attention pieces, a fake input box, the session lines. Pure: same knobs, same text. @public */
export function stripPreview(width: number, theme: Theme, now = Date.now()): string[] {
	const out: string[] = [];
	// Work: todo, then the work line; drawn by the owning plugins' own renderers (registered previews).
	for (const id of ["todo", "subagents"]) if (stripOn(id)) out.push(...(stripPreviewer(id)?.(width, theme, now) ?? []));
	if (!stripOn("subagents")) { const w = workLine([], "1 background job running", width, now, false); if (w) out.push(w); }
	// Attention: each plugin's own pieces, drawn by its registered preview.
	for (const p of STRIP_PIECES) if (p.group === "attention" && !p.id.endsWith(".width") && stripOn(p.id)) out.push(...(stripPreviewer(p.id)?.(width, theme, now) ?? []));
	// The input box.
	out.push("─".repeat(width), "  ask phi anything", "─".repeat(width));
	// Session: folder, then metrics and model.
	const loc = [stripOn("folder") ? "~/workspace/tools/phi (main)" : ""].filter(Boolean);
	if (loc.length) out.push(loc.join("  "));
	const m = [stripOn("input") && `↑${formatTokens(48200)}`, stripOn("output") && `↓${formatTokens(9100)}`, stripOn("cacheRead") && `R${formatTokens(1_200_000)}`,
		stripOn("cacheWrite") && `W${formatTokens(61000)}`, stripOn("cacheHit") && cacheHitPart(91.4), stripOn("tokenSpeed") && " 62.0 tok/s",
		stripOn("cost") && "$1.204", stripOn("context") && " 31.0%/250k"].filter(Boolean).join(" ");
	const model = !stripOn("model") ? "" : [stripOn("provider") ? "(anthropic)" : "", "claude-opus-5-5", stripOn("thinking") ? "high" : ""].filter(Boolean).join(" ");
	if (m || model) { const room = width - visibleWidth(m) - visibleWidth(model); out.push(room >= 2 ? m + " ".repeat(room) + model : `${m}  ${model}`); }
	return out.map(l => truncateToWidth(l, width, ""));
}

type Row = { kind: "preset" } | { kind: "head"; title: string } | { kind: "piece"; id: string };
// Built when the page opens: plugins add their pieces at load (registerStripPieces).
const rowsNow = (): Row[] => [{ kind: "preset" }, ...STRIP_GROUPS.flatMap(g => [{ kind: "head", title: g.title } as Row, ...STRIP_PIECES.filter(p => p.group === g.id).map(p => ({ kind: "piece", id: p.id }) as Row)])];

/** The /strip page component: preview, then the list. Exported for tests. @public */
export function stripPage(theme: Theme, done: () => void, rerender: () => void = () => {}) {
	const ROWS = rowsNow(), pickable = ROWS.map((r, i) => r.kind === "head" ? -1 : i).filter(i => i >= 0);
	let at = 0;  // index into pickable
	const cycle = () => {
		const r = ROWS[pickable[at]];
		if (r.kind === "preset") applyStripPreset(stripPreset() === "lean" ? "full" : "lean");
		else if (r.kind === "piece") { const p = STRIP_PIECES.find(x => x.id === r.id)!; setStripValue(p.id, p.values[(p.values.indexOf(stripValue(p.id)) + 1) % p.values.length]); }
		rerender();
	};
	return {
		render(width: number): string[] {
			const w = Math.max(20, width);
			const lines = [theme.fg("accent", theme.bold("Strip")), "", ...stripPreview(w - 2, theme).map(l => `  ${theme.fg("dim", l)}`), ""];
			const labelW = Math.max(...STRIP_PIECES.map(p => p.label.length), 6);
			ROWS.forEach((r, i) => {
				const sel = pickable[at] === i, lead = sel ? theme.fg("accent", "> ") : "  ";
				if (r.kind === "head") return lines.push("", theme.bold(r.title));
				const [label, value] = r.kind === "preset" ? ["Preset", stripPreset()] : [STRIP_PIECES.find(p => p.id === r.id)!.label, stripValue(r.id)];
				lines.push(`${lead}${label.padEnd(labelW + 2)}${value}`);
			});
			lines.push("", theme.fg("dim", STRIP_HINT));
			return lines.map(l => truncateToWidth(l, width, ""));
		},
		invalidate() {},
		handleInput(data: string) {
			if (matchesKey(data, "up")) at = (at + pickable.length - 1) % pickable.length;
			else if (matchesKey(data, "down")) at = (at + 1) % pickable.length;
			else if (matchesKey(data, "enter") || data === " ") return cycle();
			else if (matchesKey(data, "escape")) return done();
			rerender();
		},
	};
}

export function registerStripCommand(pi: ExtensionAPI): void {
	pi.registerCommand("strip", {
		description: "Choose what shows around the input: work lines, attention, session line",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return ctx.ui.notify("/strip requires the interactive terminal", "error");
			await ctx.ui.custom((tui: any, theme: any, _kb: unknown, done: (v: undefined) => void) => stripPage(theme, () => done(undefined), () => tui.requestRender()));
		},
	});
}
