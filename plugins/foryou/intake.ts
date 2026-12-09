// brook 12-09 (4u decision): ONE intake for outside senders (mlinfra, …). Contract: docs/method/4u-intake.md.
// The CLI (scripts/4u.mjs) and POST /api/foryou/intake both call intake(); the dedupe key is source+key,
// stored as items.source_key `intake:<source>:<key>`.
import { openItems, setTitle, type DbItem } from "./db.ts";
import { addItem, removeItem } from "./items.ts";

export interface IntakeReq { op?: unknown; source?: unknown; key?: unknown; text?: unknown; refs?: unknown; why?: unknown }
export type IntakeReply = { id: string; status: "added" | "updated" | "unchanged" | "resolved" | "not_found" };
export class IntakeError extends Error {}

const MAX_TEXT = 300;
const cutText = (t: string) => { const s = t.replace(/\s+/g, " ").trim(); return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s; };
const str = (v: unknown, name: string) => { if (typeof v !== "string" || !v.trim()) throw new IntakeError(`${name} needed`); return v.trim(); };

export function intake(r: IntakeReq, dir?: string): IntakeReply {
	const op = r.op;
	if (op !== "add" && op !== "resolve") throw new IntakeError("op must be add or resolve");
	const source = str(r.source, "source").slice(0, 80), key = str(r.key, "key").slice(0, 200);
	if (/^health$/i.test(source)) throw new IntakeError("source 'health' is reserved for the health runner");
	const sk = `intake:${source}:${key}`, open = openItems(dir).find(i => i.source_key === sk);
	return op === "resolve" ? resolve(r, source, open, dir) : add(r, source, sk, open, dir);
}

function resolve(r: IntakeReq, source: string, open: DbItem | undefined, dir?: string): IntakeReply {
	if (r.why !== undefined && typeof r.why !== "string") throw new IntakeError("why must be text");
	if (!open) return { id: "", status: "not_found" };
	removeItem(open.id, `${source}: ${String(r.why ?? "").trim() || "resolved"}`.slice(0, 200), dir);
	return { id: open.id, status: "resolved" };
}

function add(r: IntakeReq, source: string, sk: string, open: DbItem | undefined, dir?: string): IntakeReply {
	const text = cutText(str(r.text, "text"));
	if (r.refs !== undefined && (!Array.isArray(r.refs) || r.refs.some(x => typeof x !== "string"))) throw new IntakeError("refs must be a list of text");
	if (open) {
		if (open.title === text) return { id: open.id, status: "unchanged" };
		setTitle(open.id, text, dir);
		return { id: open.id, status: "updated" };
	}
	const it = addItem({ text, source, sourceKey: sk, refs: (r.refs as string[] | undefined)?.slice(0, 40) }, dir);
	if (!it) throw new Error("could not add the item");
	return { id: it.id, status: "added" };
}
