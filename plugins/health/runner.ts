// brook 12-05 (4u alerts B v2): the ONE writer of system alerts on the 4u list (source "health"). A small list of checks,
// each ok | fail(detail) | skip. Fail upserts one item keyed health:<check id> (extra.count + 1, extra.last_seen, the newest
// detail as its text); ok closes it with "passed <time>"; skip (nothing known yet) leaves it as it is.
// The other writers only record facts: phi-codex marks dead logins (kv accounts-health), the 4u daemon its sources
// (foryou.db sources) and model streak (meta model_error), scripts/nightly.mjs its result (kv nightly), release.mjs its
// fetch and deploy failures (kv release-fetch-fails, <kv>-deploy-failed).
import { homedir } from "node:os";
import { accounts, outcomes, type AccountOutcome } from "../account/accounts.ts";
import { kvGet, kvSet } from "../core/phidb.ts";
import { configProblem } from "../core/config.ts";
import { checkDisk, checkMemory, phiDirHints, readFreeBytes, readMemory, readSwapBytes } from "./resources.ts";

export const HEALTH = "health";
export type Result = { id: string; fail?: string; skip?: boolean };
export type Check = { id: string; run: () => Omit<Result, "id"> | Promise<Omit<Result, "id">> };
const keyOf = (id: string) => `${HEALTH}:${id}`;
// foryou.db is 4u's store; loaded lazily so health loads without the 4u plugin (and no static cross-plugin import).
const store = () => import("../foryou/db.ts");

const tilde = (p: string, home: string) => p.startsWith(home) ? `~${p.slice(home.length)}` : p;
/** Dead logins (phi-codex marks them on a refused token) with the command that signs each in again. */
export function checkAccounts(o: { outcomes: Record<string, Pick<AccountOutcome, "reason">>; homes?: Record<string, string | undefined>; home?: string }) {
	const home = o.home ?? homedir();
	const dead = Object.entries(o.outcomes).filter(([, v]) => v?.reason === "dead").map(([id]) => `${id} is signed out (token refused); sign in again: CODEX_HOME=${tilde(o.homes?.[id] ?? `${home}/.codex-${id}`, home)} codex login --device-auth`);
	return dead.length ? { fail: `ChatGPT account ${dead.join("; ")}` } : {};
}

type SourceRow = { name: string; last_ok: string | null; last_error: string | null; error_at: string | null };
/** A source (a chat, the Feishu chat list, Gmail…) that failed and has had no good read for over an hour. */
export function checkSources(rows: SourceRow[], now = Date.now(), hours = 1) {
	const bad = rows.filter(s => s.error_at && (!s.last_ok || s.last_ok < s.error_at) && now - Date.parse(s.last_ok ?? s.error_at) > hours * 3_600_000)
		.map(s => `${s.name}: no good read for ${Math.round((now - Date.parse(s.last_ok ?? s.error_at!)) / 3_600_000)} h (${String(s.last_error ?? "").slice(0, 120)})`);
	return bad.length ? { fail: `4u cannot read ${bad.length} source${bad.length === 1 ? "" : "s"}: ${bad.slice(0, 4).join("; ")}${bad.length > 4 ? ` (+${bad.length - 4} more)` : ""}` } : {};
}

/** The 4u round's model call: the same error 3 rounds in a row (foryou.db meta model_error = {error, n}). */
export function checkModel(streak: { error: string; n: number } | null | undefined) {
	return streak && streak.n >= 3 ? { fail: `4u model step failed ${streak.n} rounds in a row: ${streak.error.slice(0, 200)}` } : {};
}

export type Nightly = { ok?: boolean; text?: string; lastGreen?: string; failures?: { file: string; name: string; error?: string; culprit?: string }[]; at?: string; quarantined?: string[]; bump?: { from: string; to: string; kept: boolean; revertError?: string } };
/** Last night's full run (kv nightly, written by scripts/nightly.mjs). No record yet = skip. */
export function checkNightly(n: Nightly | undefined) {
	if (!n || n.ok === undefined) return { skip: true };
	const q = n.quarantined?.length ? `${n.quarantined.length} test file${n.quarantined.length === 1 ? "" : "s"} quarantined (flaky twice in 7 days): ${n.quarantined.join(", ")}; fix and remove from tests/quarantine.json` : "";
	if (!n.ok && n.bump && !n.bump.kept) return {}; // a red night on a new pi is the pi bump's failure, not the tests'
	return !n.ok ? { fail: `nightly: ${n.text || "red, see ~/.phi/logs/nightly.log"}${q ? `; ${q}` : ""}` } : q ? { fail: `nightly: ${q}` } : {};
}
/** The nightly's pi auto-update: a newer pi that broke tests was reverted. */
export function checkPiBump(n: Nightly | undefined) {
	if (!n || n.ok === undefined) return { skip: true };
	const b = n.bump;
	if (!b || b.kept) return {};
	return { fail: `pi ${b.to} broke tests; staying on ${b.from} (see ~/.phi/logs/nightly.log)${b.revertError ? `; the revert failed: ${b.revertError}` : ""}` };
}

/** phi release: git fetch failing in a row, or the relay deploy given up for a sha (scripts/release.mjs records both). */
export function checkRelease(o: { fetchFails: number; deployFailed: unknown }, fetchAlertAt = 5, tries = 3) {
	const d = o.deployFailed && typeof o.deployFailed === "object" ? o.deployFailed as { sha?: string; tries?: number } : undefined;
	const parts = [o.fetchFails >= fetchAlertAt ? `git fetch failed ${o.fetchFails} times in a row, nothing new goes live (check the proxy: mk net)` : "",
		d && (d.tries ?? 0) >= tries ? `the relay did not deploy for ${d.sha} after ${d.tries} tries; the phone gets an older build (node scripts/deploy-relay.mjs)` : ""].filter(Boolean);
	return parts.length ? { fail: `phi release: ${parts.join("; ")}; see ~/.phi/logs/release.log` } : {};
}

const codexHomes = () => Object.fromEntries(accounts("codex").map(a => [a.id, a.dir]));
export const CHECKS: Check[] = [
	// brook 12-06: a config.json edit that breaks the schema while Phi runs: the running processes keep the last good one; say what to fix.
	{ id: "config", run: () => { const p = configProblem(); return p ? { fail: `${p}; running sessions keep the last good config, a new one will not start` } : {}; } },
	{ id: "accounts", run: () => checkAccounts({ outcomes: outcomes(), homes: codexHomes() }) },
	{ id: "sources", run: async () => checkSources((await store()).sourceRows()) },
	{ id: "4u-model", run: async () => { const m = (await store()).getMeta("model_error"); return checkModel(m ? JSON.parse(m) : null); } },
	{ id: "nightly", run: () => checkNightly(kvGet<Nightly | undefined>("nightly", undefined)) },
	{ id: "pi-bump", run: () => checkPiBump(kvGet<Nightly | undefined>("nightly", undefined)) },
	{ id: "memory", run: () => checkMemory({ read: readMemory }) },
	{ id: "disk", run: () => checkDisk({ freeBytes: readFreeBytes, hints: phiDirHints, swapBytes: readSwapBytes }) },
	{ id: "release", run: () => checkRelease({ fetchFails: Number(kvGet("release-fetch-fails", "0")) || 0, deployFailed: kvGet("relay-deploy-failed", "") }) },
];

export async function runChecks(checks: Check[] = CHECKS): Promise<Result[]> {
	const out: Result[] = [];
	for (const c of checks) {
		try { out.push({ id: c.id, ...await c.run() }); }
		catch (e) { out.push({ id: c.id, fail: `check ${c.id} failed to run: ${(e as Error).message}` }); }
	}
	return out;
}

/**
 * brook 12-10 (approved plan): a check an agent can fix goes to that agent, not to brook's list (chat/alert.ts): phi's own
 * nightly, pi bump and release to the phi session, Mac memory and disk to hub. The rest need brook himself (a login, a
 * config edit, a source he must reconnect) and stay 4u items.
 */
export const OWNER: Record<string, string> = { nightly: "phi", "pi-bump": "phi", release: "phi", memory: "hub", disk: "hub" };
type Deliver = (r: { to: string; from: string; key: string; text: string; fixed?: boolean }) => Promise<unknown>;
const deliverDefault: Deliver = async r => (await import("../chat/alert.ts")).deliverAlert(r);

/** One owned check to its agent. An item left from before the owner rule is closed: the agent has it now. */
async function toOwner(x: Result, to: string, db: Awaited<ReturnType<typeof store>>, dir: string | undefined, deliver: Deliver): Promise<boolean> {
	const old = db.openItems(dir).find(i => i.source_key === keyOf(x.id));
	if (old) db.closeItem(old.id, `sent to ${to}`, dir);
	try { await deliver({ to, from: HEALTH, key: x.id, text: x.fail ?? "", ...(x.fail ? {} : { fixed: true }) }); return !!x.fail; }
	catch { return false; /* the owner is unknown here (a fresh Mac): the alert is not lost, it is sent again next run */ }
}

/** Results -> the owner agent (OWNER) or the 4u list: one open item per failing check, closed when it passes. */
export async function applyResults(results: Result[], dir?: string, now = new Date(), deliver: Deliver = deliverDefault): Promise<{ opened: string[]; updated: string[]; closed: string[]; sent: string[] }> {
	const db = await store(), at = now.toISOString(), r = { opened: [] as string[], updated: [] as string[], closed: [] as string[], sent: [] as string[] };
	for (const x of results) {
		if (x.skip) continue;
		if (OWNER[x.id]) { if (await toOwner(x, OWNER[x.id], db, dir, deliver)) r.sent.push(x.id); continue; }
		const key = keyOf(x.id), open = db.openItems(dir).find(i => i.source_key === key);
		if (x.fail) {
			if (open) { db.setTitleExtra(open.id, x.fail, { ...open.extra, count: Number(open.extra.count ?? 1) + 1, last_seen: at }, dir); r.updated.push(x.id); }
			else { db.insertItem({ title: x.fail, source: HEALTH, sourceKey: key, who: HEALTH, created: at, extra: { count: 1, last_seen: at } }, dir); r.opened.push(x.id); }
		} else if (open && db.closeItem(open.id, `passed ${at}`, dir)) r.closed.push(x.id);
	}
	return r;
}

/** One run, at most every `everyMs` across all Phi processes (phi.db kv health-run-at). */
export async function healthRun(o: { dir?: string; now?: Date; everyMs?: number; force?: boolean } = {}) {
	const now = o.now ?? new Date(), last = Number(kvGet("health-run-at", 0)) || 0;
	if (!o.force && now.getTime() - last < (o.everyMs ?? 9 * 60_000)) return undefined;
	kvSet("health-run-at", now.getTime());
	const results = await runChecks();
	return { results, ...await applyResults(results, o.dir, now) };
}

// `node plugins/health/runner.ts` runs it once now (and prints what it did).
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	const r = await healthRun({ force: true });
	console.log(JSON.stringify(r, null, 1));
}
