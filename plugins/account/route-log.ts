// The files around decide(): the failure log it reads and the printout it writes.
// phi.db log rows of kind "route-event" (was route-events.jsonl, brook 11-20): one per failure, written by any session. Each carries the code
//   version; lines of another version (an old session that has not reloaded) are ignored.
// phi.db kv "route" (was $PHI_HOME/route.json): a printout of the current decision for people and labels. Nothing decides from it.
import { join } from "node:path";
import { kvGet, kvSet, logAdd, logRead } from "../core/phidb.ts";
import { homedir } from "node:os";
import { accounts, agyBinary, agySignedIn, currentUsage, noteOutcome, recordAccountUsed, routable, sessionAccounts, usage } from "./accounts.ts";
import { AGY_ACCOUNT, agyUsage } from "./agy.ts";
import type { Outcome } from "../shared/route-outcome.ts";
import { decide, live, type Acct, type Ask, type Decision, type Ev, type Family, type Model, type Seat } from "./route-decide.ts";
import { recheck } from "./usage-recheck.ts";
import { ROUTING_DEFAULTS, routingSpec, type RoutingSpec } from "./routing-spec.ts";

/** Bump when the meaning of an event line changes. */
export const ROUTER_V = 1;
// A failed account waits until the time the provider's answer named (retry-after, reset header), within these bounds.
export const WAIT = { unknownMs: 30 * 60_000, minMs: 60_000, maxMs: 6 * 3600_000 };
const KEEP_MS = 7 * 24 * 3600_000;
const EXHAUSTED = "Auto stopped: no provider has a usable account.";
const clock = (t?: number) => t ? new Date(t).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "unknown";
/** The stop message: which accounts are out, when each may reset, and how to switch. Names no model. */
function stopMessage(accts: Acct[], events: Ev[], now: number, families: Family[], locked?: Model): string {
	const failed = live(events, accts, now);
	const lines = accts.filter(a => families.includes(a.family as Family)).map(a => {
		const until = Math.max(0, ...failed.filter(e => e.account === a.id).map(e => e.until));
		const why = !a.usable ? "not usable (signed out, switched off or wrong login)" : until ? `out, may reset ${clock(Math.max(until, a.resetAt ?? 0))}` : a.left === 0 ? `0% left, resets ${clock(a.resetAt)}` : "out";
		return `${a.id}: ${why}`;
	});
	const head = locked ? `Stopped: every ${locked.family} account is out (${locked.model.split("/")[0]} is locked by your pick).` : EXHAUSTED;
	return [head, ...lines, "/model to switch."].join("\n");
}

/** When a failure may be over: the reset time if known, within WAIT. */
export const untilFor = (now: number, reset?: number) => Math.min(Math.max(Number.isFinite(reset) && reset! > now ? reset! : now + WAIT.unknownMs, now + WAIT.minMs), now + WAIT.maxMs);

/** One row per failure in phi.db (SQLite WAL: many processes append safely). */
export function appendEvent(home: string, e: Omit<Ev, "v">): void {
	logAdd("route-event", { v: ROUTER_V, ...e }, e.at, home);
}
export function readEvents(home: string, now = Date.now()): Ev[] {
	const out: Ev[] = [];
	for (const { data: e } of logRead("route-event", now - KEEP_MS, home)) {
		if (e?.v === ROUTER_V && typeof e.account === "string" && typeof e.model === "string" && (e.kind === "limit" || e.kind === "auth")
			&& (e.scope === "model" || e.scope === "account") && Number.isFinite(e.at) && Number.isFinite(e.until) && e.at > now - KEEP_MS) out.push(e);
	}
	return out;
}

export interface Inputs { home: string; models: Model[]; accounts: Acct[]; seats: Seat[]; session: string; now?: number; spec?: RoutingSpec; ask?: Ask; recheck?: boolean; find: (provider: string, id: string) => unknown }
/** This session's decision, printed to phi.db kv "route" when it changed. Throws when a model is unknown or nothing is usable. */
export function current(i: Inputs): Decision {
	if (!i.models.length) throw new Error("Invalid routing policy: no Claude or Codex model in scope");
	for (const s of i.models) { const [provider, id] = s.model.split("/"); if (!i.find(provider!, id!)) throw new Error(`Auto model unavailable: ${s.model}`); }
	const now = i.now ?? Date.now(), events = readEvents(i.home, now);
	if (i.recheck !== false) void recheck(events, i.accounts, now)?.catch(() => undefined);
	const d = decide(i.models, i.accounts, events, now, i.seats, i.session, i.spec ?? ROUTING_DEFAULTS, i.ask);
	print(i.home, d, now);
	if (!d) throw new Error(stopMessage(i.accounts, events, now, i.ask?.locked ? [i.ask.locked.family] : [...new Set(i.models.map(m => m.family))], i.ask?.locked));
	return d;
}

/** A stop names no model: nothing was switched to. */
function print(home: string, d: Decision | undefined, now: number): void {
	const [provider, model] = d ? d.model.split("/") : [null, null];
	const next = { provider, model, account: d?.account ?? null, reason: d ? "Auto policy" : "Auto stopped" };
	const was = kvGet<any>("route", undefined, home);
	if (was) { const { since: _s, ...w } = was; if (JSON.stringify(w) === JSON.stringify(next)) return; }
	try { kvSet("route", { ...next, since: now }, home); } catch { /* a printout: a failed write changes no decision */ }
}

/** Record one reported failure of an account on a model. `reset` = the time the provider's answer named, if any. */
export function record(home: string, model: string, account: string, f: { kind: Ev["kind"]; scope: Ev["scope"]; reset?: number }, now = Date.now()): void {
	appendEvent(home, { at: now, account, model, kind: f.kind, scope: f.scope, until: untilFor(now, f.reset) });
}

const phiHome = () => process.env.PHI_HOME ?? join(homedir(), ".phi");
/**
 * The accounts as data for decide(): every Claude and Codex account, whether it can be used at all (enabled, signed in,
 * not organization-denied) and its last usage reading. Nothing here enables one.
 */
export function evidence(now = Date.now()): Acct[] {
	const u = usage();
	const out: Acct[] = [...accounts("claude"), ...accounts("codex")].map(a => {
		const use = u[a.id];
		return { id: a.id, family: a.provider === "codex" ? "codex" : "claude", usable: routable(a, now),
			left: use?.left, readAt: use?.checkedAt, resetAt: Date.parse(use?.resetsAt ?? "") || undefined };
	});
	// brook 12-21: Google (agy) is one account, its Gemini quota read by `agy usage` (agy.ts), only windows still current.
	if (agyBinary()) {
		const raw = agyUsage(), use = currentUsage(raw, now).u;
		out.push({ id: AGY_ACCOUNT, family: "google", usable: agySignedIn(), left: use.left, readAt: raw?.checkedAt, resetAt: Date.parse(use.resetsAt ?? "") || undefined });
	}
	return out;
}
/** kv "session-accounts" as data for decide(): the account each session's last request ran on, and when. */
export function seats(): Seat[] {
	return Object.entries(sessionAccounts()).flatMap(([k, v]) => {
		if (!v?.active) return [];
		const [family, session] = k.includes(":") ? [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)] : ["claude", k];
		return [{ session, account: v.active, family, at: v.at ?? 0 }];
	});
}

/**
 * The account layer, the same for Auto and a picked model (brook 12-09: "two layers"; Auto only picks the model). The
 * accounts this request may try, in order: decide() with the model locked, so the session keeps its account. When every
 * account has a failure on record, the best one is still tried, so the provider's own answer is what the user sees.
 */
export function accountOrder(model: string, family: Family, sessionId?: string, now = Date.now()): string[] {
	const all = evidence(now), m = { model, family }, seat = sessionId ?? "", s = seats(), spec = routingSpec();
	// Locked to this model's provider: moving to another provider is Auto's job, one layer up.
	const one = { ...spec, provider: { ...spec.provider, switch_when_locked_out: false } }, ask: Ask = { locked: m, parent: process.env.PI_SUBAGENT_PARENT_SESSION };
	const d = decide([], all, readEvents(phiHome(), now), now, s, seat, one, ask);
	return d?.accounts ?? decide([], all.map(a => ({ ...a, left: a.left === 0 ? undefined : a.left })), [], now, s, seat, one, ask)?.accounts.slice(0, 1) ?? [];
}
/**
 * What an account the provider really tried answered. A limit or login failure goes to the failure log at once (so Auto,
 * one layer up, sees it on its next decision); every answer is noted as the account's last one; the account that
 * answered is the one the footer shows.
 */
export function reportAnswer(model: string, family: Family, sessionId: string | undefined, account: string, outcome: Outcome, meta: { status?: number; requestId?: string | null } = {}): void {
	try {
		if (outcome.kind === "limit" || outcome.kind === "auth") record(phiHome(), model, account, outcome);
		if (outcome.kind === "ok" && sessionId) recordAccountUsed(sessionId, account, family);
		// A login that could not be read gave no answer to note.
		if (meta.status !== undefined) noteOutcome(account, meta.status, outcome.kind === "ok" ? "ok" : outcome.kind === "limit" ? "quota" : outcome.kind === "auth" && outcome.reason !== "token" ? outcome.reason : "other", meta.requestId);
	} catch { /* the log is unwritable: the request's own answer stands */ }
}
