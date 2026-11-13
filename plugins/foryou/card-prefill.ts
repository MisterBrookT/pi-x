// Picking a 4u card fills brook's input instead of sending (brook 11-03): he edits, or presses Enter.
// The line starts with "↳ ". Unchanged, it sends the picked answer. Edited, his text becomes the answer.
// With the "↳ " deleted, it is a normal message and the card stays.
export const PREFILL_MARK = "↳ ";

/**
 * brook 11-13: "the input box should add a little decoration for 4u item, so that it is very easy to see it. like
 * [the image chip] we do for image." A picked 4u item sits in the input as a chip, like "▣ image 3  1910×184":
 * a mark, "4u", who, the gist; his own text goes after it. On send the chip becomes the item itself (chipExpand).
 */
export const CHIP_MARK = "◈ 4u";
export interface ChipRow { id: string; who?: string; gist: string; full?: string; source?: string }
const one = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => [...s].length > n ? `${[...s].slice(0, n - 1).join("")}…` : s;
export const chipLabel = (r: ChipRow) => [CHIP_MARK, clip(one(r.who), 16), clip(one(r.gist), 56)].filter(Boolean).join("  ");
/** What the agent receives for a chip: the item's id, source, who and gist (and the longer reason when there is one). */
export const chipItem = (r: ChipRow) => { const g = one(r.gist), f = one(r.full); return `[4u item ${r.id}${r.source ? `, ${one(r.source)}` : ""}: ${[one(r.who), g].filter(Boolean).join(": ")}${f && f !== g ? ` (${clip(f, 300)})` : ""}]`; };
/** Every chip of a current row in the text becomes its item; other text is left as typed. Longest label first. */
export function chipExpand(text: string, rows: ChipRow[]): string {
	if (!text.includes(CHIP_MARK)) return text;
	let out = text;
	for (const r of [...rows].sort((a, b) => chipLabel(b).length - chipLabel(a).length)) out = out.replaceAll(chipLabel(r), chipItem(r));
	return out;
}

export interface Prefill { id: string; text: string }

export const prefillText = (label: string, title: string) => `${PREFILL_MARK}${label}: ${title.replace(/\s+/g, " ").trim()}`;

/** What a sent message means for a pending prefill: the picked answer, his own words, or a normal message. */
export function prefillOutcome(sent: string, p: Prefill | undefined): { kind: "same" } | { kind: "edited"; text: string } | { kind: "none" } {
	const t = sent.trim();
	if (!p || !t.startsWith(PREFILL_MARK.trim())) return { kind: "none" };
	if (t === p.text.trim()) return { kind: "same" };
	// Several picks: his instruction is whatever is not one of the picked "↳" lines.
	const picked = new Set(p.text.split("\n").map(l => l.trim()));
	const own = t.split("\n").map(l => l.trim()).filter(l => l && !picked.has(l)).map(l => l.replace(/^↳\s*/, "")).join("\n").trim()
		|| (picked.size === 1 ? t.slice(PREFILL_MARK.trim().length).trim() : "");
	return own ? { kind: "edited", text: own } : { kind: "none" };
}
