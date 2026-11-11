// brook, 2026-11-11: "change the 4u memory adding approach, not in 4u, instead, they should just as a normal question.
// you know. so that i can decide instantly. this make whole thing more simple."
// Every agent change to brook's memory or rule files is asked right away in the calling session, like the question tool:
// Save / Don't save. No queue: with no UI nothing is written and the agent asks brook in its reply.

// brook 11-11 (later): it IS the normal question (plugins/question askQuestion): context lines, Save / Don't save, and a
// typed "Something else" on the Mac and the phone card. A typed answer is not applied; it goes back to the asking agent.
import { askQuestion } from "../core/ask-question.ts";

export const SAVE = "Save", DONT = "Don't save";
export type Answer = { kind: "save" | "no" | "noui" } | { kind: "typed"; text: string };
type Ask = { id: string; question: string; context: string; events?: any };

/** Ask brook now. "noui" when the session has no dialog UI (headless helper, print mode). Unanswered: Don't save. */
export async function askBrook(ctx: any, q: Ask): Promise<Answer> {
	if (!ctx?.hasUI || typeof ctx?.ui?.custom !== "function") return { kind: "noui" };
	const events = q.events ?? { on: () => () => {}, emit() {} };
	// The question context turns "- x" into a bullet; a true minus keeps removed lines readable.
	const context = q.context.replace(/^- /gm, "\u2212 ");
	try {
		const { result } = await askQuestion(events, q.id, { question: q.question, context, options: [{ label: SAVE, description: "Apply this change now" }, { label: DONT, description: "Change nothing" }] }, ctx, 1);
		if (!result) return { kind: "no" };
		if (result.wasCustom) return { kind: "typed", text: result.answer };
		return { kind: result.answer === SAVE ? "save" : "no" };
	} catch { return { kind: "noui" }; }
}

/** What the asking agent gets back when brook typed instead of choosing. */
export const typedText = (id: string, text: string) => `Not saved: brook answered in his own words instead of Save. Nothing was written. Read his reply and act on it (discuss, change the proposal and ask again, or drop it):\nbrook on proposal ${id}: ${text}`;

export const noUiText = "Not saved: this session cannot ask brook (no UI). Nothing was written. Ask brook in your reply, with the exact lines; do not retry or work around this.";
export const declinedText = "Not saved: brook chose Don't save. Nothing was written; do not retry.";

/** Lines removed and added, in order (a set diff is enough for short rule files; whitespace-only lines skipped). */
export function lineDiff(before: string, after: string): string {
	const b = before.split("\n"), a = after.split("\n"), bs = new Set(b), as = new Set(a);
	const out = [...b.filter(l => l.trim() && !as.has(l)).map(l => `- ${l}`), ...a.filter(l => l.trim() && !bs.has(l)).map(l => `+ ${l}`)];
	return out.length ? out.slice(0, 40).join("\n") + (out.length > 40 ? `\n… ${out.length - 40} more` : "") : "(no visible change)";
}
