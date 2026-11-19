// The files around decide(): the failure log it reads and the printout it writes.
// $PIX_HOME/route-events.jsonl: append-only, one line per failure, written by any session. Each line carries the code
//   version; lines of another version (an old session that has not reloaded) are ignored.
// $PIX_HOME/route.json: a printout of the current decision for people and labels. Nothing decides from it.
import { appendFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { accounts, choice, noteOutcome, recordAccountUsed, routable, sessionAccounts, usage } from "../../packages/accountkit/index.ts";
import { createDispatch, type Routing } from "./auto-dispatch.ts";
import { decide, type Acct, type Decision, type Ev, type Family, type Model, type Pin, type Seat } from "./route-decide.ts";

/** Bump when the meaning of an event line changes. */
export const ROUTER_V = 1;
// A failed account waits until the time the provider's answer named (retry-after, reset header), within these bounds.
export const WAIT = { unknownMs: 30 * 60_000, minMs: 60_000, maxMs: 6 * 3600_000 };
const KEEP_MS = 7 * 24 * 3600_000;
export const EXHAUSTED = "Auto stopped: no model has a usable account. Pick a model, or wait for an account to reset.";
const logFile = (home: string) => join(home, "route-events.jsonl");

/** When a failure may be over: the reset time if known, within WAIT. */
export const untilFor = (now: number, reset?: number) => Math.min(Math.max(Number.isFinite(reset) && reset! > now ? reset! : now + WAIT.unknownMs, now + WAIT.minMs), now + WAIT.maxMs);

/** One line, one write: appends from several processes never mix (O_APPEND, far below the pipe-buffer size). */
export function appendEvent(home: string, e: Omit<Ev, "v">): void {
	mkdirSync(home, { recursive: true });
	appendFileSync(logFile(home), JSON.stringify({ v: ROUTER_V, ...e }) + "\n");
}
export function readEvents(home: string, now = Date.now()): Ev[] {
	let text = "";
	try { text = readFileSync(logFile(home), "utf8"); } catch { return []; }
	const out: Ev[] = [];
	for (const line of text.split("\n")) {
		if (!line) continue;
		let e: any;
		try { e = JSON.parse(line); } catch { continue; /* a torn last line */ }
		if (e?.v === ROUTER_V && typeof e.account === "string" && typeof e.model === "string" && (e.kind === "limit" || e.kind === "auth")
			&& (e.scope === "model" || e.scope === "account") && Number.isFinite(e.at) && Number.isFinite(e.until) && e.at > now - KEEP_MS) out.push(e);
	}
	return out;
}

export interface Inputs { home: string; models: Model[]; accounts: Acct[]; seats: Seat[]; session: string; now?: number; pin?: Pin; find: (provider: string, id: string) => unknown }
/** This session's decision, printed to route.json when it changed. Throws when a model is unknown or nothing is usable. */
export function current(i: Inputs): Decision {
	if (!i.models.length) throw new Error("Invalid routing policy: no Claude or Codex model in scope");
	for (const s of i.models) { const [provider, id] = s.model.split("/"); if (!i.find(provider!, id!)) throw new Error(`Auto model unavailable: ${s.model}`); }
	const now = i.now ?? Date.now(), d = decide(i.models, i.accounts, readEvents(i.home, now), now, i.seats, i.session, i.pin);
	print(i.home, d, i.models, now);
	if (!d) throw new Error(EXHAUSTED);
	return d;
}

function print(home: string, d: Decision | undefined, models: Model[], now: number): void {
	const [provider, model] = (d?.model ?? models.at(-1)!.model).split("/");
	const next = { provider, model, account: d?.account ?? null, reason: d ? "Auto policy" : "Auto exhausted" };
	const path = join(home, "route.json");
	try { const { since: _s, ...was } = JSON.parse(readFileSync(path, "utf8")); if (JSON.stringify(was) === JSON.stringify(next)) return; } catch { /* missing or another shape */ }
	const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
	try { mkdirSync(home, { recursive: true }); writeFileSync(tmp, JSON.stringify({ ...next, since: now }, null, 2)); renameSync(tmp, path); }
	catch { /* a printout: a failed write changes no decision */ }
	finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
}

/** Record one reported failure of an account on a model. `reset` = the time the provider's answer named, if any. */
export function record(home: string, model: string, account: string, f: { kind: Ev["kind"]; scope: Ev["scope"]; reset?: number }, now = Date.now()): void {
	appendEvent(home, { at: now, account, model, kind: f.kind, scope: f.scope, until: untilFor(now, f.reset) });
}

const pixHome = () => process.env.PIX_HOME ?? join(homedir(), ".pix");
/**
 * The accounts as data for decide(): every Claude and Codex account, whether it can be used at all (enabled, signed in,
 * not organization-denied) and its last usage reading. Nothing here enables one.
 */
export function evidence(now = Date.now()): Acct[] {
	const u = usage();
	return [...accounts("claude"), ...accounts("codex")].map(a => {
		const use = u[a.id];
		return { id: a.id, family: a.provider === "codex" ? "codex" : "claude", usable: routable(a, now),
			left: use?.left, readAt: use?.checkedAt, resetAt: Date.parse(use?.resetsAt ?? "") || undefined };
	});
}
/** The session a request counts as: a subagent child routes as its parent (PI_SUBAGENT_PARENT_SESSION, set by pi-subagents). */
export const seatOf = (session?: string): string | undefined => process.env.PI_SUBAGENT_PARENT_SESSION || session;
/** session-accounts.json as data for decide(): the account each session's last request ran on, and when. */
export function seats(): Seat[] {
	return Object.entries(sessionAccounts()).flatMap(([k, v]) => {
		if (!v?.active) return [];
		const [family, session] = k.includes(":") ? [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)] : ["claude", k];
		return [{ session, account: v.active, family, at: v.at ?? 0 }];
	});
}
/** A pinned account (claude-route, codex-route) is an input to the decision, not a way around it. */
export function pins(): Pin {
	const pin: Pin = {};
	for (const family of ["claude", "codex"] as const) { const c = choice(family); if (c !== "auto") pin[family] = c; }
	return pin;
}

/**
 * Open one request: the accounts it may try, in order, and where their answers go. A limit or login failure is appended
 * to the failure log at once; every answer is noted as the account's last one; the account that answered is the one the
 * footer shows. The provider plugin only sends and reports (core/auto-dispatch.ts).
 */
export function openRequest(model: string, accountIds: string[], family: Family, sessionId?: string, o: { bind?: boolean; home?: string } = {}): Routing {
	const home = o.home ?? pixHome();
	return createDispatch({ modelKey: model, allowedAccountIds: accountIds, maxAttempts: accountIds.length }, o.bind === false ? undefined : sessionId, (account, outcome, meta) => {
		if (outcome.kind === "limit" || outcome.kind === "auth") record(home, model, account, outcome);
		if (outcome.kind === "ok" && seatOf(sessionId)) recordAccountUsed(seatOf(sessionId)!, account, family);
		// A login that could not be read gave no answer to note.
		if (meta.status !== undefined) noteOutcome(account, meta.status, outcome.kind === "ok" ? "ok" : outcome.kind === "limit" ? "quota" : outcome.kind === "auth" && outcome.reason !== "token" ? outcome.reason : "other", meta.requestId);
	});
}
/**
 * A picked model (/model, Ctrl+P, the phone picker): the same decision for that one model, so the session keeps its
 * account. When every account has a failure on record, the best one is still tried, so the provider's own answer is
 * what the user sees. The provider closes the request itself (finishDispatch).
 */
export function pickedRequest(model: string, family: Family, sessionId?: string, now = Date.now()): Routing {
	const all = evidence(now), home = pixHome(), m = [{ model, family }], seat = seatOf(sessionId) ?? "", s = seats();
	const d = decide(m, all, readEvents(home, now), now, s, seat, pins());
	// Last resort: one account, the best by the same rule with the failures left out.
	const ids = d?.accounts ?? decide(m, all.map(a => ({ ...a, left: a.left === 0 ? undefined : a.left })), [], now, s, seat, pins())?.accounts.slice(0, 1) ?? [];
	return openRequest(model, ids, family, sessionId, { bind: false, home });
}
