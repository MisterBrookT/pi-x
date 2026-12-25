// pi-x's own copy of the parts it uses from phi's state/index.ts (2026-12-25): same folder, same line format.
// state: the one system-wide event log (brook 11-06; envelope agreed with news-infra, mlkit/events.py is the Python twin).
// Path: $STATE_EVENTS (default ~/.phi/state/events on the Mac, ~/.cache/mlkit/events elsewhere, as in mlkit)/<kind>/<subject>.jsonl, append-only, one write per line.
// Line: {v:1, ts:<unix s>, id, host, kind, subject, part|null, event, source, ...fields}. Unknown = null, never 0.
// Readers skip partial tails, other versions and bad ts. No events = "untracked". Run events from DGX/A800 are mirrored
// into this tree by mk pull (news-infra); views read only here.
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";

const V = 1;
// Same default as mlkit/events.py: the one readable tree is on the Mac; remotes write ~/.cache/mlkit/events and are mirrored here.
export const root = () => process.env.STATE_EVENTS || join(homedir(), process.platform === "darwin" ? ".phi/state/events" : ".cache/mlkit/events");

const EVENTS: Record<string, Set<string>> = {
	run: new Set(["queued", "blocked", "started", "progress", "heartbeat", "done", "failed", "stalled", "gpu", "spend"]),
	session: new Set(["started", "model", "busy", "idle", "waiting", "reload", "ended", "heartbeat", "status", "did", "account", "turn", "rest", "tool"]),
	loop: new Set(["created", "status", "note", "line"]),
	account: new Set(["usage", "limited", "cooled", "disabled", "outcome"]),
	watchdog: new Set(["alert", "cleared"]),
};

export interface Event { v: 1; ts: number; id: string; host: string; kind: string; subject: string; part: string | null; event: string; source: string; [k: string]: unknown }

const one = (x: string) => { if (!x || x === "." || x === ".." || /[\/\\]/.test(x)) throw new Error("kind/subject must be one path component"); return x; };
const pathOf = (kind: string, subject: string, r = root()) => join(r, one(kind), `${one(subject)}.jsonl`);

export function emit(kind: string, subject: string, event: string, o: { part?: string | null; source?: string; ts?: number; root?: string; fields?: Record<string, unknown> } = {}): Event {
	if (!EVENTS[kind]?.has(event)) throw new Error(`unknown event ${event} for kind ${kind}`);
	const ts = o.ts ?? Date.now() / 1000, host = hostname().split(".")[0];
	const row: Event = { ...(o.fields ?? {}), v: V, ts, id: `${host}-${Math.round(ts * 1000)}-${randomBytes(3).toString("hex")}`, host, kind, subject, part: o.part ?? null, event, source: o.source ?? "phi" };
	const p = pathOf(kind, subject, o.root);
	mkdirSync(dirname(p), { recursive: true });
	appendFileSync(p, JSON.stringify(row) + "\n"); // one write per line: readers tolerate a torn tail
	return row;
}

/** Write a mirror event for a store that is still the record: never throws, and skipped under node:test unless the
 * test set its own STATE_EVENTS (tests must never write the real log). */
export function mirror(kind: string, subject: string, event: string, fields: Record<string, unknown>, source: string): void {
	if (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS) return;
	try { emit(kind, String(subject || "unknown").replace(/[\/\\]/g, "_"), event, { source, fields }); } catch { /* the old store is the record */ }
}

export function read(kind: string, subject: string, r = root()): Event[] {
	const p = pathOf(kind, subject, r);
	if (!existsSync(p)) return [];
	const out: Event[] = [];
	for (const l of readFileSync(p, "utf8").split("\n")) {
		let e: Event; try { e = JSON.parse(l) as Event; } catch { continue; }
		if (e && e.v === V && typeof e.ts === "number" && Number.isFinite(e.ts)) out.push(e);
	}
	return out.sort((a, b) => a.ts - b.ts);
}

export function subjects(kind: string, r = root()): string[] {
	const d = join(r, one(kind));
	return existsSync(d) ? readdirSync(d).filter(f => f.endsWith(".jsonl")).map(f => f.slice(0, -6)).sort() : [];
}
