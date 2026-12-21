/**
 * The strip: everything around the input box (brook 2026-11-22, "/strip"). One registry of pieces, each with one knob.
 * Groups by meaning: Work (todo, subagents, above the input), Attention (a plugin's own strip), Session (under the input).
 * A plugin adds its own pieces with registerStripPieces (brook 12-10, repo split: the base names no personal plugin).
 * Saved in phi.db kv "strip" (the old kv "footer" metric toggles are folded in once, then deleted). brook 12-06 (config PR 2,
 * item 7): typed in the db: on/off pieces as booleans, widths as numbers or "full", the rest their word.
 * On globalThis: every plugin loads its own copy of this module, and they must share one state.
 */
import { hostServices, type Host } from "./host-services.ts";

export type StripGroup = "work" | "attention" | "session";
export interface StripPiece { id: string; label: string; group: StripGroup; values: string[]; lean: string; full: string }

const ONOFF = ["on", "off"];
const WIDTHS = ["40", "60", "80", "full"];
const metric = (id: string, label: string, lean: "on" | "off" = "on"): StripPiece => ({ id, label, group: "session", values: ONOFF, lean, full: "on" });

export const STRIP_PIECES: StripPiece[] = [
	{ id: "todo", label: "Todo", group: "work", values: ["off", "now", "3", "all"], lean: "now", full: "all" },
	{ id: "todo.width", label: "Todo max width", group: "work", values: WIDTHS, lean: "80", full: "full" },
	{ id: "subagents", label: "Subagents", group: "work", values: ["off", "one line", "each"], lean: "one line", full: "each" },
	{ id: "subagents.width", label: "Subagents max width", group: "work", values: WIDTHS, lean: "80", full: "full" },
	metric("folder", "Folder"), metric("model", "Model"),
	metric("thinking", "Thinking level"), metric("provider", "Provider"),
	metric("input", "Input tokens"), metric("output", "Output tokens"), metric("cacheRead", "Cache reads"), metric("cacheWrite", "Cache writes"),
	metric("cacheHit", "Cache hit rate"), metric("cost", "Estimated cost", "off"), metric("context", "Context usage"),
];
/** A plugin's own pieces (and their /strip preview), added once; a /reload replaces them. A width piece is `<id>.width`. */
export function registerStripPieces(list: StripPiece[], preview?: StripPreviewer): void {
	for (const p of list) { const i = STRIP_PIECES.findIndex(x => x.id === p.id); if (i >= 0) STRIP_PIECES[i] = p; else STRIP_PIECES.push(p); }
	if (preview && list[0]) registerStripPreview(list[0].id, preview);
}
export const STRIP_WIDTHS = WIDTHS;
export const STRIP_GROUPS: { id: StripGroup; title: string }[] = [
	{ id: "work", title: "Work, above input" }, { id: "attention", title: "Attention, above input" }, { id: "session", title: "Session, under input" },
];
const piece = (id: string) => STRIP_PIECES.find(p => p.id === id);
const presetValues = (preset: "lean" | "full"): Record<string, string> => Object.fromEntries(STRIP_PIECES.map(p => [p.id, p[preset]]));

type State = { host?: Host; hasStorage?: boolean; values?: Record<string, string>; preset?: "lean" | "full"; listeners: Map<string, () => void> };
const st = (): State => ((globalThis as any).__phiStrip ??= { listeners: new Map() });

export function bindStripHost(pi: Host): void {
	const s = st();
	const hasStorage = !!hostServices(pi).kvGet;
	if (s.hasStorage !== hasStorage) s.values = undefined;
	s.host = pi;
	s.hasStorage = hasStorage;
}

const storage = () => { const pi = st().host; return pi ? hostServices(pi) : {}; };
const kvGet = <T>(key: string, fallback: T): T => storage().kvGet?.(key, fallback) ?? fallback;
const kvSet = (key: string, value: unknown) => storage().kvSet?.(key, value);
const kvDel = (key: string) => storage().kvDel?.(key);

/** Old kv "footer" ({input: true, cost: false, ...}) -> strip values; only metric ids it named. */
function migrate(): Record<string, string> | undefined {
	const old = kvGet<Record<string, unknown> | undefined>("footer", undefined);
	if (!old || typeof old !== "object") return undefined;
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(old)) if (piece(k)?.group === "session" && typeof v === "boolean") out[k] = v ? "on" : "off";
	return out;
}

/** UI value -> stored value: "on"/"off" -> boolean, "40" -> 40; and back. */
const toDb = (id: string, v: string): unknown => piece(id)?.values === ONOFF ? v === "on" : /^\d+$/.test(v) ? Number(v) : v;
const fromDb = (v: unknown): string => typeof v === "boolean" ? (v ? "on" : "off") : String(v);
const dbValues = (v: Record<string, string>) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toDb(k, x)]));

/** The saved values merged over lean (unknown ids and values dropped). */
function stripValues(): Record<string, string> {
	const s = st();
	if (!s.values) {
		let saved: Record<string, string> | undefined;
		try {
			const raw = kvGet<Record<string, unknown> | undefined>("strip", undefined);
			saved = raw && Object.fromEntries(Object.entries(raw).map(([k, x]) => [k, fromDb(x)]));
			if (!saved) { const m = migrate(); if (m) { saved = m; kvSet("strip", dbValues(m)); kvDel("footer"); } }
			else if (Object.values(raw!).some(x => typeof x === "string" && (x === "on" || x === "off" || /^\d+$/.test(x)))) kvSet("strip", dbValues(saved));
		} catch { saved = undefined; }
		// Saved values of pieces a plugin registers later are kept; stripValue checks them against the piece.
		s.values = { ...presetValues("lean"), ...saved };
	}
	return s.values;
}
/** A piece without a saved value takes the last preset applied in this process (a plugin may register it later), else lean. */
export const stripValue = (id: string): string => { const v = stripValues()[id], p = piece(id); return v !== undefined && (!p || p.values.includes(v)) ? v : p?.[st().preset ?? "lean"] ?? "off"; };
export const stripOn = (id: string): boolean => stripValue(id) !== "off";
/** "full" -> Infinity, else the number. */
export const stripWidth = (id: string): number => { const v = stripValue(`${id}.width`); return v === "full" ? Infinity : Number(v) || Infinity; };
/** lean / full when every piece matches it, else custom. */
export const stripPreset = (): "lean" | "full" | "custom" => {
	const v = stripValues();
	for (const p of ["lean", "full"] as const) if (STRIP_PIECES.every(x => stripValue(x.id) === x[p])) return p;
	return "custom";
};

function save(next: Record<string, string>, persist = true) {
	st().values = next;
	if (persist) try { kvSet("strip", dbValues(next)); } catch { /* next change saves */ }
	for (const fn of st().listeners.values()) { try { fn(); } catch { /* one plugin never blocks the others */ } }
}
export function setStripValue(id: string, value: string): void {
	if (!piece(id)?.values.includes(value)) return;
	save({ ...stripValues(), [id]: value });
}
/** persist=false: this process only (tests that draw the full strip never touch brook's phi.db). */
export const applyStripPreset = (preset: "lean" | "full", persist = true) => { st().preset = preset; save({ ...stripValues(), ...presetValues(preset) }, persist); };
/** One listener per name (a /reload replaces the old copy's). */
export function onStripChange(name: string, fn: (() => void) | undefined): void { if (fn) st().listeners.set(name, fn); else st().listeners.delete(name); }
/** Tests: forget the cached values (reread kv next time). @public */
export const resetStripCache = () => { st().values = undefined; st().preset = undefined; };

/** Preview renderers, registered by the plugin that owns the piece (todo, subagents), so /strip draws with the real code
 * without one plugin importing another. (sample input -> lines) */
export type StripPreviewer = (width: number, theme: { fg: (c: string, t: string) => string; bold: (t: string) => string }, now: number) => string[];
const previewers = (): Map<string, StripPreviewer> => ((globalThis as any).__phiStripPreview ??= new Map());
export const registerStripPreview = (id: string, fn: StripPreviewer) => { previewers().set(id, fn); };
export const stripPreviewer = (id: string): StripPreviewer | undefined => previewers().get(id);
