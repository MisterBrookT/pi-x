// brook 12-06: a limited account comes back only on a usage reading taken after its `until` (route-decide.ts live()).
// The hub's poll can fail for days (apple stayed blocked), so a session re-reads usage itself for accounts whose limit
// time has passed with no newer reading. Sessions have Pi's proxy; at most once per RECHECK_MS per process.
import { live, type Acct, type Ev } from "./route-decide.ts";

export const RECHECK_MS = 5 * 60_000;
/** Accounts with a limit whose time has passed but no reading after it: only a fresh reading can bring them back. */
export function needsReading(events: Ev[], accounts: Acct[], now: number): string[] {
	const by = new Map(accounts.map(a => [a.id, a]));
	return [...new Set(live(events, accounts, now).filter(e => e.kind === "limit" && now >= e.until && (by.get(e.account)?.readAt ?? 0) < e.until).map(e => e.account))];
}
let last = 0;
/** Read usage of both families now (the pollers skip fresh accounts), when some account needs it. Never throws. */
export function recheck(events: Ev[], accounts: Acct[], now = Date.now(), read: () => Promise<unknown> = readAll): Promise<unknown> | undefined {
	if (now - last < RECHECK_MS || !needsReading(events, accounts, now).length) return undefined;
	last = now;
	return read().catch(() => undefined);
}
async function readAll(): Promise<unknown> {
	const signal = AbortSignal.timeout(60_000);
	const [claude, codex, agy, acc] = await Promise.all([import("../phi-anthropic/account-usage.ts"), import("../phi-codex/usage.ts"), import("./agy.ts"), import("./accounts.ts")]);
	const bin = acc.agyBinary();
	return Promise.allSettled([claude.pollAccountUsage(signal), codex.pollCodexUsage(signal), bin && acc.agySignedIn() ? agy.readAgyUsage(bin) : undefined]);
}
/** @public for tests */
export const resetRecheck = () => { last = 0; };
