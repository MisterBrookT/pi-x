// brook, 2026-11-11: "change the 4u memory adding approach, not in 4u, instead, they should just as a normal question.
// you know. so that i can decide instantly. this make whole thing more simple."
// Every agent change to brook's memory or rule files is asked right away in the calling session, like the question tool:
// Save / Don't save. No queue: with no UI nothing is written and the agent asks brook in its reply.

export const SAVE = "Save", DONT = "Don't save";
export type Answer = "save" | "no" | "noui";

/** Ask brook now. "noui" when the session has no dialog UI (headless helper, print mode). */
export async function askBrook(ctx: any, title: string): Promise<Answer> {
	if (!ctx?.hasUI || typeof ctx?.ui?.select !== "function") return "noui";
	try { return (await ctx.ui.select(title, [SAVE, DONT])) === SAVE ? "save" : "no"; }
	catch { return "noui"; }
}

export const noUiText = "Not saved: this session cannot ask brook (no UI). Nothing was written. Ask brook in your reply, with the exact lines; do not retry or work around this.";
export const declinedText = "Not saved: brook chose Don't save. Nothing was written; do not retry.";

/** Lines removed and added, in order (a set diff is enough for short rule files; whitespace-only lines skipped). */
export function lineDiff(before: string, after: string): string {
	const b = before.split("\n"), a = after.split("\n"), bs = new Set(b), as = new Set(a);
	const out = [...b.filter(l => l.trim() && !as.has(l)).map(l => `- ${l}`), ...a.filter(l => l.trim() && !bs.has(l)).map(l => `+ ${l}`)];
	return out.length ? out.slice(0, 40).join("\n") + (out.length > 40 ? `\n… ${out.length - 40} more` : "") : "(no visible change)";
}
