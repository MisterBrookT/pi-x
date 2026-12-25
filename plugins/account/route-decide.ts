// The one routing decision: an interpreter of the routing spec (routing-spec.ts, config.json `routing`). No rule is
// hard-coded here; every choice below reads a spec key. One pure function: no file, no clock, no memory.
// PROVIDER: Auto tries the models it is given (chain.ts: brook's Pi scope, grouped by provider) in order: the first with a
// usable account. A model brook picked locks its provider; when all its accounts are out it moves on only if
// switch_when_locked_out, else it stops.
// ACCOUNT: the same rules for every provider, each a spec.account key.
import { currentKey } from "../shared/provider-ids.ts";
import { ROUTING_DEFAULTS, type Family, type RoutingSpec } from "./routing-spec.ts";
export type { Family };
type Scope = "model" | "account";
export interface Model { model: string; family: Family }
/** The account family that sends a "provider/id" model; undefined when no account layer serves its provider. */
export function familyOf(model: string): Family | undefined {
	const provider = model.split("/")[0] ?? "";
	// brook 12-21: Google's Gemini through agy (antigravity-acp): one account, google-agy (agy.ts).
	return provider.includes("codex") ? "codex" : provider.includes("anthropic") ? "claude" : provider.includes("antigravity") ? "google" : undefined;
}
/** A session is live while its last request is this recent; only live sessions count on an account. */
export const LIVE_MS = 30 * 60_000;
/** One account as data: `usable` = enabled, signed in as its configured email, not denied. `left` is % left, `readAt` when that was measured (epoch ms). */
export interface Acct { id: string; family: string; usable: boolean; left?: number; readAt?: number; resetAt?: number }
/** One reported failure. `limit` = quota or rate limit, `auth` = login refused or unreadable. `until` = when it may be over (epoch ms). */
export interface Ev { v: number; at: number; account: string; model: string; kind: "limit" | "auth"; scope: Scope; until: number }
/** The account a session's last request ran on (phi.db kv session-accounts), and when. */
export interface Seat { session: string; account: string; family: string; at: number }
export interface Decision { model: string; family: Family; account: string; /** the accounts to try, in order */ accounts: string[] }
/** Who asks: a picked model locks its provider; a subagent child names its parent session. */
export interface Ask { locked?: Model; parent?: string }

/**
 * Failures that still count. Down is immediate; up needs proof, never the clock alone: a limit of a usable account is
 * over only when a usage reading taken after `until` shows quota. Two failures can get no such proof and end at `until`:
 * a login failure (usage cannot be read without a login; the next request tries it once more), and a failure of an
 * account that is gone or switched off.
 */
export function live(events: Ev[], accounts: Acct[], now: number): Ev[] {
	const by = new Map(accounts.map(a => [a.id, a])), last = new Map<string, Ev>();
	for (const e of events) {
		const k = `${e.account}\n${e.scope === "account" ? "" : e.model}`, was = last.get(k);
		if (!was || e.at >= was.at) last.set(k, e);
	}
	return [...last.values()].filter(e => {
		const a = by.get(e.account);
		if (!a?.usable || e.kind === "auth") return now < e.until;
		return !(now >= e.until && (a.left ?? 0) > 0 && (a.readAt ?? 0) >= e.until);
	});
}

/** The model's usable accounts in try order: fewest live sessions first when spreading (this session not counted), ties and no-spread in config.json order. */
function pool(m: Model, accounts: Acct[], failed: Ev[], seats: Seat[], session: string, now: number, spread: boolean): string[] {
	const out = (id: string) => failed.some(e => e.account === id && (e.scope === "account" || currentKey(e.model) === currentKey(m.model)));
	const count = new Map<string, number>();
	if (spread) for (const s of seats) if (s.family === m.family && s.session !== session && now - s.at < LIVE_MS) count.set(s.account, (count.get(s.account) ?? 0) + 1);
	return accounts.filter(a => a.family === m.family && a.usable && a.left !== 0 && !out(a.id))
		.map((a, i) => [a.id, count.get(a.id) ?? 0, i] as const).sort((x, y) => x[1] - y[1] || x[2] - y[2]).map(x => x[0]);
}
const seatOf = (seats: Seat[], session: string, f: Family) => seats.filter(s => s.session === session && s.family === f).sort((x, y) => y.at - x.at)[0]?.account;

/** One provider's account by the spec's account rules; undefined when it has none for this session. */
function account(m: Model, accounts: Acct[], failed: Ev[], now: number, seats: Seat[], session: string, ask: Ask, spec: RoutingSpec): Decision | undefined {
	const r = spec.account, child = !!ask.parent, mine = seatOf(seats, session, m.family);
	const ids = pool(m, accounts, failed, seats, session, now, child ? r.spread_new_subagent : r.spread_new_session);
	const keep = (id: string) => {
		const order = [id, ...ids.filter(x => x !== id)];
		// A fallback seat is temporary: routing.account.prefer_first / prefer_last rank eligible accounts above stickiness and
		// spread, never above availability.
		const first = r.prefer_first ?? [], last = r.prefer_last ?? [];
		if (first.length || last.length) {
			const rank = (id: string) => first.includes(id) ? first.indexOf(id) - first.length : last.includes(id) ? 1 + last.indexOf(id) : 0;
			order.sort((a, b) => rank(a) - rank(b));
		}
		return { model: m.model, family: m.family, account: order[0]!, accounts: order };
	};
	if (mine && r.keep_while_working && ids.includes(mine)) return keep(mine);
	// Its account is out: without next_on_limit the session does not move to another account of this provider.
	if (mine && r.keep_while_working && !r.next_on_limit) return undefined;
	if (!ids.length) return undefined;
	const parentSeat = child && !r.spread_new_subagent ? seatOf(seats, ask.parent!, m.family) : undefined;
	if (parentSeat && ids.includes(parentSeat)) return keep(parentSeat);
	const near = new Set(accounts.filter(a => a.left !== undefined && a.left <= r.skip_below_percent).map(a => a.id));
	return keep(ids.find(id => !near.has(id)) ?? ids[0]!);
}

/** Auto (no lock): the first of `models` with an account. Locked: that model only, unless switch_when_locked_out. */
export function decide(models: Model[], accounts: Acct[], events: Ev[], now: number, seats: Seat[], session: string, spec: RoutingSpec = ROUTING_DEFAULTS, ask: Ask = {}): Decision | undefined {
	const failed = live(events, accounts, now), one = (m: Model) => account(m, accounts, failed, now, seats, session, ask, spec);
	if (ask.locked) {
		const d = one(ask.locked);
		if (d || !spec.provider.switch_when_locked_out) return d;
	}
	for (const m of models) { const d = one(m); if (d) return d; }
	return undefined;
}
