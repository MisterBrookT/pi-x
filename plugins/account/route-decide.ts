// The one routing decision (brook 11-16: "simple, easy to understand, effective"). One pure function:
// decide(models, accounts, events, now, seats, session, pin) -> model + account. No file, no clock, no memory.
// MODEL: the session's scoped models, top to bottom (DEFAULT_MODELS when there is none); the first with a usable account.
// ACCOUNT: a session sticks to one account (its prompt cache is per account). Without one, it takes the usable account
// of the family with the fewest live sessions (ties: config.json accounts order), skipping accounts near their limit
// (NEAR_LIMIT_LEFT) unless nothing else is usable. Only a session whose account is out moves. A subagent child is its own
// session, so parallel children spread. A pin (config.json route.claude / route.codex) is the only account of its family.
import { modelFor } from "../core/models.ts";
export type Scope = "model" | "account";
export type Family = "claude" | "codex";
export interface Model { model: string; family: Family }
/** With no scoped list: the `main` role, then `fallback` (core/models.ts; config.json `models` overrides). */
export const defaultModels = (): Model[] => (["main", "fallback"] as const).map(r => modelFor(r)).map(model => ({ model, family: /claude/.test(model) ? "claude" : "codex" }));
export const DEFAULT_MODELS: Model[] = defaultModels();
/** A session is live while its last request is this recent; only live sessions count on an account. */
export const LIVE_MS = 30 * 60_000;
/** A new pick skips an account whose known % left is at or below this, unless no other account is usable. */
export const NEAR_LIMIT_LEFT = 5;
/** One account as data: `usable` = enabled, signed in, not denied. `left` is % left, `readAt` when that was measured (epoch ms). */
export interface Acct { id: string; family: string; usable: boolean; left?: number; readAt?: number; resetAt?: number }
/** One reported failure. `limit` = quota or rate limit, `auth` = login refused or unreadable. `until` = when it may be over (epoch ms). */
export interface Ev { v: number; at: number; account: string; model: string; kind: "limit" | "auth"; scope: Scope; until: number }
/** The account a session's last request ran on (pix.db kv session-accounts), and when. */
export interface Seat { session: string; account: string; family: string; at: number }
export type Pin = Partial<Record<Family, string>>;
export interface Decision { model: string; family: Family; account: string; /** the accounts to try, in order */ accounts: string[] }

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

/** The model's usable accounts, fewest live sessions first (this session not counted), ties in config.json accounts order. */
function pool(m: Model, accounts: Acct[], failed: Ev[], seats: Seat[], session: string, now: number, pin: Pin): string[] {
	const out = (id: string) => failed.some(e => e.account === id && (e.scope === "account" || e.model === m.model)), want = pin[m.family];
	const count = new Map<string, number>();
	for (const s of seats) if (s.family === m.family && s.session !== session && now - s.at < LIVE_MS) count.set(s.account, (count.get(s.account) ?? 0) + 1);
	return accounts.filter(a => a.family === m.family && a.usable && a.left !== 0 && !out(a.id) && (!want || a.id === want))
		.map((a, i) => [a.id, count.get(a.id) ?? 0, i] as const).sort((x, y) => x[1] - y[1] || x[2] - y[2]).map(x => x[0]);
}

/** The first model with a usable account, on this session's account when it is still usable; undefined when none. */
export function decide(models: Model[], accounts: Acct[], events: Ev[], now: number, seats: Seat[], session: string, pin: Pin = {}): Decision | undefined {
	const failed = live(events, accounts, now);
	for (const m of models) {
		const ids = pool(m, accounts, failed, seats, session, now, pin);
		if (!ids.length) continue;
		const mine = seats.filter(s => s.session === session && s.family === m.family).sort((x, y) => y.at - x.at)[0]?.account;
		const near = new Set(accounts.filter(a => a.left !== undefined && a.left <= NEAR_LIMIT_LEFT).map(a => a.id));
		const account = mine && ids.includes(mine) ? mine : ids.find(id => !near.has(id)) ?? ids[0]!;
		return { model: m.model, family: m.family, account, accounts: [account, ...ids.filter(id => id !== account)] };
	}
	return undefined;
}
