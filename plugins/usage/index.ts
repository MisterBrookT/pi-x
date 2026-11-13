// Records every model response's token usage, tagged by what started the run (brook 11-05: find which coordination triggers burn most).
// Recording only. Read it with `packages/usagekit/cli.ts`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { classify, fromMessage, record, type Trigger } from "../../packages/usagekit/index.ts";
import { lastAccountUsed } from "../../packages/accountkit/index.ts";
import { mirror } from "../../state/index.ts";
import { registerCacheWatch } from "../core/cache-watch.ts";

export default function usage(pi: ExtensionAPI, opts: { write?: typeof record } = {}) {
	const write = opts.write ?? record;
	registerCacheWatch(pi);
	let trigger: Trigger = "unknown", lastSource: string | undefined, turn = 0;
	pi.on("input", e => { lastSource = e.source; return { action: "continue" as const }; });
	pi.on("before_agent_start", (e: any) => {
		trigger = e.messageType === "custom" ? classify({ messageType: "custom", customType: String(e.message?.customType ?? "") }) : classify({ messageType: "user", prompt: String(e.prompt ?? ""), source: lastSource });
		lastSource = undefined; turn = 0;
	});
	pi.on("turn_end", (e: any, ctx: any) => {
		const m = e.message;
		if (m?.role !== "assistant") return;
		const session = String(pi.getSessionName?.() ?? ctx?.sessionManager?.getSessionId?.() ?? "unknown");
		const id = ctx?.sessionManager?.getSessionId?.();
		const account = id && (m.provider === "pix-anthropic" || m.provider === "pix-codex") ? lastAccountUsed(id, m.provider === "pix-codex" ? "codex" : "claude") : undefined;
		try {
			const r = fromMessage(m, { session, trigger, turn: turn++, account });
			write(r);
			if (!opts.write) { const { part, ...f } = r; mirror("session", id ?? session, "turn", { ...f, hop: part === "hop", ...(typeof m.durationMs === "number" ? { ms: Math.round(m.durationMs) } : {}) }, "usage"); } // "part" is an envelope field
		} catch { /* recording must never break a turn */ }
	});
}
