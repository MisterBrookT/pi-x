import { splitModelKey } from "./model-key.ts";
import { familyVersion } from "../shared/models.ts";
// The files around decide(): the failure log it reads and the printout it writes.
// phi.db log rows of kind "route-event" (was route-events.jsonl, brook 11-20): one per failure, written by any session. Each carries the code
//   version; lines of another version (an old session that has not reloaded) are ignored.
// phi.db kv "route" (was $PHI_HOME/route.json): a printout of the current decision for people and labels. Nothing decides from it.
import { dataDir, kvGet, kvSet, logAdd, logRead } from "./store.ts";
import { accounts, agyBinary, agySignedIn, currentUsage, noteOutcome, recordAccountUsed, routable, sessionAccounts, usage } from "./accounts.ts";
import { AGY_ACCOUNT, agyUsage } from "./agy.ts";
import type { Outcome } from "../shared/route-outcome.ts";
import { decide, live, type Acct, type Ask, type Decision, type Ev, type Family, type Model, type Seat } from "./route-decide.ts";
import { recheck } from "./usage-recheck.ts";
import { ROUTING_DEFAULTS, routingSpec, type RoutingSpec } from "./routing-spec.ts";
import { currentKey } from "../shared/provider-ids.ts";

/** Bump when the meaning of an event line changes. */
export const ROUTER_V = 1;
// A failed account waits until the time the provider's answer named (retry-after, reset header).
export const WAIT = { unknownMs: 30 * 60_000 };
const KEEP_MS = 7 * 24 * 3600_000;
const EXHAUSTED = "Auto stopped: no provider has a usable account.";
const clock = (t?: number) => t ? new Date(t).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "unknown";
/** "claude-fable-5-2" -> "fable"; an id with no family name -> itself. */
const familyName = (id: string) => familyVersion(id)?.family ?? id;
/** The models of `known` this account can still run: none of a family at its limit, the newest of each other family. */
function stillWorks(a: Acct, limits: Ev[], known: Model[]): string[] {
	const out = new Set(limits.map(e => familyName(splitModelKey(e.model)[1]!))), newest = new Map<string, string>();
	const version = (id: string) => familyVersion(id)?.version ?? [];
	const newer = (x: number[], y: number[]) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); return false; };
	for (const m of known) {
		const id = splitModelKey(m.model)[1]!, name = familyName(id), was = newest.get(name);
		if (m.family === a.family && !out.has(name) && (!was || newer(version(id), version(was)))) newest.set(name, id);
	}
	return [...newest.values()];
}
/** One account's line. A limit of one model is said as that, with the models that still work (brook 12-24: a Fable-only limit
 * read as the whole account being out until 28 Dec). */
function accountLine(a: Acct, failed: Ev[], known: Model[]): { text: string; open: boolean } {
	const shut = (why: string) => ({ text: `${a.id}: ${why}`, open: false });
	if (!a.usable) return shut("not usable (signed out, switched off or wrong login)");
	const mine = failed.filter(e => e.account === a.id), until = Math.max(0, ...mine.filter(e => e.scope === "account").map(e => e.until));
	if (until) return shut(`out, may reset ${clock(Math.max(until, a.resetAt ?? 0))}`);
	if (a.left === 0) return shut(`0% left, resets ${clock(a.resetAt)}`);
	if (!mine.length) return shut("out");
	const name = (e: Ev) => { const f = familyName(splitModelKey(e.model)[1]!); return f[0]!.toUpperCase() + f.slice(1); };
	const works = stillWorks(a, mine, known);
	return { text: `${a.id}: ${mine.map(e => `${name(e)} limit, may reset ${clock(e.until)}`).join("; ")}${works.length ? `; still works: ${works.join(", ")}` : ""}`, open: true };
}
/** The stop message: which accounts or models are out, when each may reset, what still works, and how to switch. */
function stopMessage(accts: Acct[], events: Ev[], now: number, families: Family[], known: Model[], locked?: Model): string {
	const failed = live(events, accts, now);
	const lines = accts.filter(a => families.includes(a.family as Family)).map(a => accountLine(a, failed, known));
	const head = locked ? `Stopped: every ${locked.family} account is out (${splitModelKey(locked.model)[0]} is locked by your pick).`
		: lines.some(l => l.open) ? "Auto stopped: no account can run this role's models now." : EXHAUSTED;
	return [head, ...lines.map(l => l.text), "/model to switch."].join("\n");
}

/** When a failure may be over: the provider reset when known, otherwise a short default. */
export const untilFor = (now: number, reset?: number) => reset !== undefined && Number.isFinite(reset) && reset > now ? reset : now + WAIT.unknownMs;

/** One row per failure in phi.db (SQLite WAL: many processes append safely). */
export function appendEvent(home: string, e: Omit<Ev, "v">): void {
	logAdd("route-event", { v: ROUTER_V, ...e }, e.at, home);
}
export function readEvents(home: string, now = Date.now()): Ev[] {
	const out: Ev[] = [];
	for (const { data } of logRead("route-event", now - KEEP_MS, home)) {
		const e = data as Ev & { v?: number } | undefined; // a row of another version or shape is skipped by the checks below
		if (e?.v === ROUTER_V && typeof e.account === "string" && typeof e.model === "string" && (e.kind === "limit" || e.kind === "auth")
			&& (e.scope === "model" || e.scope === "account") && Number.isFinite(e.at) && Number.isFinite(e.until) && e.at > now - KEEP_MS) out.push({ ...e, model: currentKey(e.model) });
	}
	return out;
}

export interface Inputs { home: string; models: Model[]; /** every model that can be picked, to name what still works in a stop */ known?: Model[]; accounts: Acct[]; seats: Seat[]; session: string; now?: number; spec?: RoutingSpec; ask?: Ask; recheck?: boolean; find: (provider: string, id: string) => unknown }
/** This session's decision, printed to phi.db kv "route" when it changed. Throws when a model is unknown or nothing is usable. */
export function current(i: Inputs): Decision {
	if (!i.models.length) throw new Error("Invalid routing policy: no Claude or Codex model in scope");
	for (const s of i.models) { const [provider, id] = splitModelKey(s.model); if (!i.find(provider!, id!)) throw new Error(`Auto model unavailable: ${s.model}`); }
	const now = i.now ?? Date.now(), events = readEvents(i.home, now);
	if (i.recheck !== false) void recheck(events, i.accounts, now)?.catch(() => undefined);
	const d = decide(i.models, i.accounts, events, now, i.seats, i.session, i.spec ?? ROUTING_DEFAULTS, i.ask);
	print(i.home, d, now);
	if (!d) throw new Error(stopMessage(i.accounts, events, now, i.ask?.locked ? [i.ask.locked.family] : [...new Set(i.models.map(m => m.family))], i.known ?? [], i.ask?.locked));
	return d;
}

/** A stop names no model: nothing was switched to. */
function print(home: string, d: Decision | undefined, now: number): void {
	const [provider, model] = d ? splitModelKey(d.model) : [null, null];
	const next = { provider, model, account: d?.account ?? null, reason: d ? "Auto policy" : "Auto stopped" };
	const was = kvGet<any>("route", undefined, home);
	if (was) { const { since: _s, ...w } = was; if (JSON.stringify(w) === JSON.stringify(next)) return; }
	try { kvSet("route", { ...next, since: now }, home); } catch { /* a printout: a failed write changes no decision */ }
}

/** Record one reported failure of an account on a model. `reset` = the time the provider's answer named, if any. */
export function record(home: string, model: string, account: string, f: { kind: Ev["kind"]; scope: Ev["scope"]; reset?: number }, now = Date.now()): void {
	appendEvent(home, { at: now, account, model: currentKey(model), kind: f.kind, scope: f.scope, until: untilFor(now, f.reset) });
}

const phiHome = dataDir;
/**
 * The accounts as data for decide(): every Claude and Codex account, whether it can be used at all (enabled, signed in,
 * not organization-denied) and its last usage reading. Nothing here enables one. `google` says whether agy is signed in
 * (the account rows pass the saved answer, so reading them never starts agy).
 */
export function evidence(now = Date.now(), google: () => boolean | undefined = agySignedIn): Acct[] {
	const u = usage();
	const out: Acct[] = [...accounts("claude"), ...accounts("codex")].map(a => {
		const use = u[a.id];
		return { id: a.id, family: a.provider === "codex" ? "codex" : "claude", usable: routable(a, now),
			left: use?.left, readAt: use?.checkedAt, resetAt: Date.parse(use?.resetsAt ?? "") || undefined };
	});
	// brook 12-21: Google (agy) is one account, its Gemini quota read by `agy usage` (agy.ts), only windows still current.
	if (agyBinary()) {
		const raw = agyUsage(), use = currentUsage(raw, now).u;
		out.push({ id: AGY_ACCOUNT, family: "google", usable: !!google(), left: use.left, readAt: raw?.checkedAt, resetAt: Date.parse(use.resetsAt ?? "") || undefined });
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
 * accounts this request may try, in order: decide() with the model locked, never bypassing usage or live failures.
 */
export function accountOrder(model: string, family: Family, sessionId?: string, now = Date.now()): string[] {
	const all = evidence(now), m = { model, family }, seat = sessionId ?? "", s = seats(), spec = routingSpec();
	// Locked to this model's provider: moving to another provider is Auto's job, one layer up.
	const one = { ...spec, provider: { ...spec.provider, switch_when_locked_out: false } }, ask: Ask = { locked: m, parent: process.env.PI_SUBAGENT_PARENT_SESSION };
	const d = decide([], all, readEvents(phiHome(), now), now, s, seat, one, ask);
	return d?.accounts ?? [];
}
/** One row (log kind "thinking-retry") each time a request went out again without its thinking blocks. No content. */
export function noteThinkingRetry(model: string, account: string | undefined, session: string | undefined, status: number): void {
	try { logAdd("thinking-retry", { model, account, session, status }); } catch { /* the log is unwritable: the answer stands */ }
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
