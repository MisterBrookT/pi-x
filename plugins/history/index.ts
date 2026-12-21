import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { withSpecialistExposure } from "../shared/host-services.ts";
import { filesFor, indexAll, indexFile, readEntry, search } from "./store.ts";

/** history_search / history_read: search past conversation, including what compaction dropped. Read-only, local. */
export default function registerHistory(pi: ExtensionAPI) {
	const current = (ctx: ExtensionContext) => ctx.sessionManager.getSessionFile?.();
	const refresh = (ctx: ExtensionContext) => { const f = current(ctx); if (f) try { indexFile(f); } catch { /* index is best effort */ } };
	pi.on("agent_end", (_e, ctx) => refresh(ctx));

	pi.registerTool(withSpecialistExposure(pi, defineTool({
		name: "history_search",
		label: "History search",
		description: "Search past conversation in Pi sessions, including what compaction dropped: user text, assistant text and compaction summaries (no tool output). Returns short snippets with time, session and id; read a whole message with history_read.",
		promptSnippet: "Search past conversation lost to compaction",
		promptGuidelines: ["When you need something said earlier that is no longer in context (a rule, a decision, a number), use history_search before asking brook again."],
		parameters: Type.Object({
			query: Type.String({ description: "Words to find (3+ characters each; Chinese works)" }),
			session: Type.Optional(Type.String({ description: "Session name or id fragment; default this session; \"all\" for every session" })),
			since: Type.Optional(Type.String({ description: "ISO date/time, inclusive" })),
			until: Type.Optional(Type.String({ description: "ISO date/time, exclusive" })),
			limit: Type.Optional(Type.Number({ minimum: 1, maximum: 20, description: "Default 5" })),
		}),
		async execute(_id, p, _signal, _update, ctx) {
			let files: string[] | undefined;
			if (!p.session) { const f = current(ctx); if (f) { indexFile(f); files = [f]; } }
			else { indexAll(); if (p.session !== "all") files = filesFor(p.session); }
			if (files && !files.length) return { content: [{ type: "text", text: `No session matches "${p.session}".` }], details: { hits: [] } };
			const hits = search({ query: p.query, files, since: p.since, until: p.until, limit: p.limit });
			const text = hits.length ? hits.map(h => `${h.at.slice(0, 16).replace("T", " ")}, ${h.session}, ${h.role}, id ${h.id}\n${h.snippet}`).join("\n\n") : `No match for "${p.query}"${p.session ? "" : " in this session (try session=\"all\")"}.`;
			return { content: [{ type: "text", text }], details: { hits: hits.map(({ snippet: _, ...h }) => h) } };
		},
	})));

	pi.registerTool(withSpecialistExposure(pi, defineTool({
		name: "history_read",
		label: "History read",
		description: "Read one past message by the id from history_search (up to 4000 characters; offset pages through longer ones).",
		parameters: Type.Object({
			id: Type.String({ description: "id from history_search" }),
			offset: Type.Optional(Type.Number({ minimum: 0 })),
		}),
		async execute(_id, p) {
			const r = readEntry(p.id, p.offset ?? 0);
			return { content: [{ type: "text", text: r ? `${r.at.slice(0, 16).replace("T", " ")}, ${r.session}, ${r.role}\n${r.text}` : `No message ${p.id}.` }], details: r ? { id: r.id, total: r.total } : {} };
		},
	})));
}
