// brook 12-14: there is no 4u session any more; each meta session leads its area (docs/agents.md). A prompt from the 4u
// list (Reply now, Show, Do all, a multi-select answer, a filtered batch brought back) goes to the meta session of the
// item's area when that can be told, else to the session brook has open, else nowhere: the item stays on the 4u list.
// The area: the item's line, source or adding session, matched to a live session by name; that session's top meta
// session on the board (parents, brook's drag included, from base plugins/remote/hub/groups.ts) leads it.
import { kvGet } from "../shared/phidb.ts";
import type { HubLiveSession } from "../core/hub-plugin.ts";
import { buildBoard } from "../remote/hub/groups.ts";
import { getItem, getLine } from "./db.ts";

export interface Target { id: string; name: string; by: "area" | "open" }

/** The names an item's area may go by: its line (id and name), its source, the session that added it, an intake's sender. */
export function areaNames(itemId: string | undefined, dir?: string): string[] {
	const it = itemId ? getItem(itemId, dir) : undefined;
	if (!it) return [];
	const line = it.line ? getLine(it.line, dir) : undefined, intake = it.source_key.startsWith("intake:") ? it.source_key.split(":")[1] : "";
	return [it.line, line?.name, it.source, String(it.extra?.by ?? ""), intake].map(s => String(s ?? "").trim().toLowerCase()).filter(Boolean);
}

/** Where a 4u prompt goes: the meta session over the item's area, else the open session, else undefined. Pure but for the board's parents. */
export function routeTarget(o: { names: string[]; open?: string; live: HubLiveSession[]; parents?: Record<string, string> }): Target | undefined {
	const board = buildBoard(o.live, [], o.parents ?? (() => { try { return kvGet<Record<string, string>>("session-parents", {}) ?? {}; } catch { return {}; } })());
	const by = new Map(board.sessions.map(s => [s.id, s]));
	const metaOver = (id: string) => {
		let meta: string | undefined;
		for (let s = by.get(id), n = 0; s && n < 20; s = s.parent ? by.get(s.parent) : undefined, n++) if (s.role === "meta") meta = s.id;
		return meta;
	};
	for (const name of o.names) {
		const hits = board.sessions.filter(s => s.kind === "session" && s.name.toLowerCase() === name);
		const meta = [...new Set(hits.map(s => metaOver(s.id)).filter(Boolean))];
		if (meta.length === 1) return { id: meta[0]!, name: by.get(meta[0]!)!.name, by: "area" };
	}
	const open = o.open && by.get(o.open);
	return open ? { id: open.id, name: open.name, by: "open" } : undefined;
}

/** What the phone is told when nothing can take it. */
export const KEPT = "No meta session for this and no session open: it stays on your 4u list.";
