// brook 12-19 (Google works; /account did not list it): the Google (Antigravity, agy) account's facts for /account and the
// Accounts rows. Plan: the tier the Pi bridge (pi-agy-acp) saw at its last start, in its catalog.json. Quota: `agy usage
// --output-format json` (Gemini group: 5-hour and weekly remaining with reset times), read at most once a minute, kept in
// phi.db kv `agy-usage` so a later read can tell its age.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { kvGet, kvSet } from "../core/phidb.ts";
import { quietly } from "../core/stale.ts";
import type { Usage } from "./accounts.ts";

const KEY = "agy-usage";
const FRESH_MS = 60_000;

/** The plan name, e.g. "Google AI Pro" (pi-agy-acp's catalog.json `tier.name`). */
export function agyPlan(home = homedir()): string | undefined {
	try {
		const name = JSON.parse(readFileSync(join(process.env.PI_AGY_HOME || join(home, ".pi", "agent", "cache", "antigravity-acp"), "catalog.json"), "utf8"))?.tier?.name;
		return typeof name === "string" && name.trim() ? name.trim() : undefined;
	} catch { return undefined; }
}

interface Bucket { window?: string; remaining_fraction?: number; reset_time?: string }
/** The Gemini group's 5h and weekly buckets from `agy usage --output-format json`, as a Usage (percent left). */
export function parseAgyUsage(text: string, now = Date.now()): Usage | undefined {
	let j: { command?: { data?: { groups?: { name?: string; buckets?: Bucket[] }[] } } };
	try { j = JSON.parse(text); } catch { return undefined; }
	const g = j.command?.data?.groups?.find(x => /gemini/i.test(x.name ?? ""));
	if (!g?.buckets) return undefined;
	const b = (w: string) => g.buckets!.find(x => x.window === w);
	const pct = (x?: Bucket) => typeof x?.remaining_fraction === "number" ? Math.round(x.remaining_fraction * 1000) / 10 : undefined;
	const five = b("5h"), week = b("weekly");
	const u: Usage = { checkedAt: now };
	if (pct(five) !== undefined) { u.fiveHourLeft = pct(five); if (five!.reset_time) u.fiveHourResetsAt = five!.reset_time; }
	if (pct(week) !== undefined) { u.sevenDayLeft = pct(week); if (week!.reset_time) u.sevenDayResetsAt = week!.reset_time; }
	const lows = [u.fiveHourLeft, u.sevenDayLeft].filter((v): v is number => v !== undefined);
	if (lows.length) { u.left = Math.min(...lows); const at = u.left === u.fiveHourLeft ? u.fiveHourResetsAt : u.sevenDayResetsAt; if (at) u.resetsAt = at; }
	return u;
}

/** The last stored reading (any age). */
export const agyUsage = (): Usage | undefined => kvGet<Usage | undefined>(KEY, undefined);

/** Read `agy usage` now unless the stored reading is under a minute old; a failure keeps the old reading (it then shows its age). */
export function readAgyUsage(bin: string, o: { now?: () => number; run?: (bin: string) => Promise<string> } = {}): Promise<Usage | undefined> {
	const now = o.now ?? Date.now, last = agyUsage();
	if (last?.checkedAt !== undefined && now() - last.checkedAt < FRESH_MS) return Promise.resolve(last);
	const run = o.run ?? (b => new Promise<string>((ok, bad) => execFile(b, ["usage", "--output-format", "json"], { timeout: 20_000 }, quietly((e: Error | null, out: string) => e ? bad(e) : ok(String(out))))));
	return run(bin).then(out => { const u = parseAgyUsage(out, now()); if (u) kvSet(KEY, u); return u ?? last; }, () => last);
}
