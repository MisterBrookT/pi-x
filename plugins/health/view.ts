// One view model for /health (brook 12-19): each subview is a list of sections; the terminal draws them as text
// (renderText) and the phone page draws the same JSON as HTML (web/view.ts). Display only: never sent to the model.
type Table = { head: string[]; rows: string[][]; link?: string[] };
export type Section = { title: string; lines?: string[]; table?: Table; red?: boolean };

const pad = (s: string, w: number) => s + " ".repeat(Math.max(0, w - [...s].length));
function tableText(t: Table): string[] {
	const w = t.head.map((h, i) => Math.max([...h].length, ...t.rows.map(r => [...(r[i] ?? "")].length)));
	return [t.head.map((h, i) => pad(h, w[i]!)).join("  ").trimEnd(), ...t.rows.map(r => r.map((c, i) => pad(c, w[i]!)).join("  ").trimEnd())];
}
export function renderText(sections: Section[]): string {
	return sections.map(s => [s.title, ...(s.lines ?? []), ...(s.table ? tableText(s.table) : [])].join("\n")).join("\n\n");
}

export const median = (xs: number[]) => quantile(xs, 0.5);
/** Nearest-rank quantile; undefined for no values. */
export function quantile(xs: number[], q: number): number | undefined {
	if (!xs.length) return undefined;
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}
/** 42 s, 3.4 m, 2.1 h, 3.0 d. */
export function dur(ms: number | undefined): string {
	if (ms === undefined || !Number.isFinite(ms)) return "-";
	const s = ms / 1000;
	return s < 90 ? `${Math.round(s)}s` : s < 5400 ? `${(s / 60).toFixed(1)}m` : s < 129600 ? `${(s / 3600).toFixed(1)}h` : `${(s / 86400).toFixed(1)}d`;
}
export const ago = (t: number | undefined, now: number) => t === undefined ? "-" : `${dur(now - t)} ago`;
const BARS = "▁▂▃▄▅▆▇█";
export const spark = (xs: number[]) => { const m = Math.max(...xs, 1); return xs.map(x => x ? BARS[Math.min(7, Math.round((x / m) * 7))] : " ").join(""); };
