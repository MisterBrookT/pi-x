// Picking a For you card fills brook's input instead of sending (brook 11-03): he edits, or presses Enter.
// The line starts with "↳ ". Unchanged, it sends the picked answer. Edited, his text becomes the answer.
// With the "↳ " deleted, it is a normal message and the card stays.
export const PREFILL_MARK = "↳ ";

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
