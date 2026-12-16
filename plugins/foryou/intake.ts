// Outside senders may resolve their existing notices, never add or update them.
import { ADD_REFUSED, openItems, type DbItem } from "./db.ts";
import { removeItem } from "./items.ts";

export interface IntakeReq { op?: unknown; source?: unknown; key?: unknown; why?: unknown }
export type IntakeReply = { id: string; status: "resolved" | "not_found" };
export class IntakeError extends Error {}

const str = (v: unknown, name: string) => { if (typeof v !== "string" || !v.trim()) throw new IntakeError(`${name} needed`); return v.trim(); };

export function intake(r: IntakeReq, dir?: string): IntakeReply {
	const op = r.op;
	if (op === "add") throw new IntakeError(ADD_REFUSED);
	if (op !== "resolve") throw new IntakeError("op must be resolve");
	const source = str(r.source, "source").slice(0, 80), key = str(r.key, "key").slice(0, 200);
	const sk = `intake:${source}:${key}`, open = openItems(dir).find(i => i.source_key === sk);
	return resolve(r, source, open, dir);
}

function resolve(r: IntakeReq, source: string, open: DbItem | undefined, dir?: string): IntakeReply {
	if (r.why !== undefined && typeof r.why !== "string") throw new IntakeError("why must be text");
	if (!open) return { id: "", status: "not_found" };
	removeItem(open.id, `${source}: ${String(r.why ?? "").trim() || "resolved"}`.slice(0, 200), dir);
	return { id: open.id, status: "resolved" };
}
