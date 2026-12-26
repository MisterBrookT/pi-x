// Checks record failures and route owned alerts to their sessions, never to 4u.
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { kvGet, kvSet, logAdd } from "../shared/phidb.ts";
import { configDefaults, configProblem, readConfig } from "../shared/config.ts";
import { checkDisk, checkMemory, readFreeBytes, readMemory, readSwapBytes, readWakeMs, type MemoryState } from "./resources.ts";
import { diskHints, indexRun, viewsRun } from "./child.ts";
import { handOutIssues } from "./issue-tasks.ts";
import { checkLostMessages } from "./lost-messages.ts";
import { checkOldVersions } from "./old-versions.ts";
import { checkDaemon, checkMsgsync } from "./services.ts";
import { leftJobs } from "../job/left.ts";
import { checkSessionMemory } from "./session-memory.ts";
import { devRepos } from "./dev-store.ts";
import { githubLate, githubNight, readGithubNights } from "./github-nightly.ts";
import { nightSources, trackNightly, type Nightly, type NightSource } from "./nightly-issues.ts";
import { checkOwner, readOwners, repoOwner, type Owners } from "./owners.ts";

export const HEALTH = "health";
/** `run`: the source run the result is about (the nightly's `at`); its alert is sent once per run, never reminded. `repo`: it goes to that repo's owner. */
export type Result = { id: string; fail?: string; skip?: boolean; run?: string; repo?: string };
export type Check = { id: string; run: () => Omit<Result, "id"> | Promise<Omit<Result, "id">> };
// foryou.db is 4u's store; loaded lazily so health loads without the 4u plugin (and no static cross-plugin import).
const store = () => import("../foryou/db.ts");

type SourceRow = { name: string; last_ok: string | null; last_error: string | null; error_at: string | null };
/** A source (a chat, the Feishu chat list, Gmail…) that failed and has had no good read for over an hour. */
export function checkSources(rows: SourceRow[], now = Date.now(), hours = 1) {
	const bad = rows.filter(s => s.error_at && (!s.last_ok || s.last_ok < s.error_at) && now - Date.parse(s.last_ok ?? s.error_at) > hours * 3_600_000)
		.map(s => `${s.name}: no good read for ${Math.round((now - Date.parse(s.last_ok ?? s.error_at!)) / 3_600_000)} h (${String(s.last_error ?? "").slice(0, 120)})`);
	return bad.length ? { fail: `4u cannot read ${bad.length} source${bad.length === 1 ? "" : "s"}: ${bad.slice(0, 4).join("; ")}${bad.length > 4 ? ` (+${bad.length - 4} more)` : ""}` } : {};
}

/** The 4u round's model call: the same error 3 rounds in a row (foryou.db meta model_error = {error, n}). The text has no running count: a changed text is a new alert. */
export function checkModel(streak: { error: string; n: number } | null | undefined) {
	return streak && streak.n >= 3 ? { fail: `4u model step failed 3 rounds in a row: ${streak.error.slice(0, 200)}` } : {};
}

/** One night's full run. No record yet = skip. */
export function checkNightly(n: Nightly | undefined): Omit<Result, "id"> {
	if (!n || n.ok === undefined) return { skip: true };
	if (n.ok) return {};
	// Every red file has an issue and an owner (nightly-issues.ts); the alert is for a red that names no file.
	const crashed = (n.packages ?? []).some(x => x.code !== 0 && !x.breaks && !x.failed?.length);
	if (!crashed && !n.problem && (n.failures?.length || n.packages?.some(x => x.breaks?.length || x.failed?.length))) return { skip: true };
	return { fail: `nightly: ${n.text || "red, see ~/.phi/logs/nightly.log"}`, ...(n.at ? { run: n.at } : {}) };
}
/** Every repo's last night in one check: red while any night has a red without a file, ok when all are green. */
export function checkNights(nights: NightSource[]): Omit<Result, "id"> {
	const all = nights.map(n => checkNightly(n.night)), bad = all.filter(r => r.fail);
	if (!bad.length) return all.length && all.every(r => !r.skip) ? {} : { skip: true };
	const run = bad.flatMap(r => r.run ?? []).join(" ");
	return { fail: bad.map(r => r.fail).join("; "), ...(run ? { run } : {}) };
}
/** A schedule that started nothing for 32 h, per repo: its owner is told, at most once a day. */
export const checkLate = (repos: { name: string; slug: string }[], late = githubLate): Result[] =>
	repos.map(r => { const text = late(r.slug); return { id: `nightly-late:${r.name}`, repo: r.name, ...(text ? { fail: `${r.name}: ${text}` } : {}) }; });
const nights = () => nightSources(devRepos(), githubNight, kvGet<Nightly | undefined>("nightly", undefined));
/** The nightly's pi auto-update: a newer pi that did not go in. `why` since phi #317: broken tests, a closed PR or no result in time. */
export function checkPiBump(n: Nightly | undefined) {
	if (!n || (n.ok === undefined && !n.at)) return { skip: true };
	const b = n.bump;
	if (!b || b.kept) return {};
	return { fail: b.why ? `pi ${b.to} not merged: ${b.why}; staying on ${b.from}${b.url ? ` (${b.url})` : ""}` : `pi ${b.to} broke tests; staying on ${b.from} (see ~/.phi/logs/nightly.log)`, ...(n.at ? { run: n.at } : {}) };
}

/** phi 2026-12-25: a rollback's notice was a 4u add, always refused. Now a row (kv release-rolled-back), cleared when a later release held up. */
function rolledBackText(row: unknown): string {
	const r = row && typeof row === "object" ? row as { release?: string; to?: string; why?: string } : undefined;
	return r?.release ? `${r.release} was rolled back to ${r.to ?? "the release before"}: ${r.why || "no reason given"}` : "";
}
/** phi release: git fetch failing in a row, or the relay deploy given up for a sha (scripts/release.mjs records both). */
// brook 2026-12-21 (dev-loop): a broken upgrade check (kv release-upgrade-broken, set by the base's release.mjs, cleared
// when one passes) went unseen 51 times: its 4u add was refused. It is part of this check now.
const FETCH_ALERT_AT = 5;
export function checkRelease(o: { fetchFails: number; deployFailed: unknown; upgradeBroken?: unknown; rolledBack?: unknown }, fetchAlertAt = FETCH_ALERT_AT, tries = 3) {
	const d = o.deployFailed && typeof o.deployFailed === "object" ? o.deployFailed as { sha?: string; tries?: number } : undefined;
	const u = o.upgradeBroken && typeof o.upgradeBroken === "object" ? o.upgradeBroken as { sha?: string; why?: string } : undefined;
	const parts = [rolledBackText(o.rolledBack), o.fetchFails >= fetchAlertAt ? `git fetch failed ${fetchAlertAt} or more times in a row, nothing new goes live (check the proxy: mls net)` : "",
		d && (d.tries ?? 0) >= tries ? `the relay did not deploy for ${d.sha} after ${d.tries} tries; the phone gets an older build (node scripts/deploy-relay.mjs)` : "",
		u ? `the upgrade check is broken (${u.why ?? "no reason"}); ${u.sha} went live without it` : ""].filter(Boolean);
	return parts.length ? { fail: `phi release: ${parts.join("; ")}; see ~/.phi/logs/release.log` } : {};
}

const CHECKS_STOPPED_MS = 30 * 60_000;
/** phi's release job writes kv release-checked = {at, repo} each time a check ends normally (2026-12-25). None for 30 min of
 * awake time: it stopped. Its own check, so "fixed" is not held back by another release problem. Old, but the Mac woke less
 * than 30 min ago: not known yet, so no "fixed" either. Failing fetches have their alert in checkRelease. `run`: one alert per outage. */
export function checkReleaseChecks(o: { last: unknown; wokeAt: number; fetchFails: number }, now = Date.now()) {
	const last = o.last && typeof o.last === "object" ? o.last as { at?: unknown; repo?: unknown } : undefined, at = last?.at;
	if (typeof at !== "number" || !Number.isFinite(at)) return { skip: true };
	if (now - at <= CHECKS_STOPPED_MS) return {};
	if (o.fetchFails >= FETCH_ALERT_AT || now - o.wokeAt <= CHECKS_STOPPED_MS) return { skip: true };
	return { fail: `phi release: no release check has finished for over 30 min, so nothing new goes live; see ~/.phi/logs/release.log${typeof last?.repo === "string" && last.repo ? ` and the checkout the job starts from, ${last.repo}` : ""}`, run: String(at) };
}

const fetchFails = () => Number(kvGet("release-fetch-fails", "0")) || 0;
/** The 4u interval; the default when config.json does not load (the config check names that). */
const roundMs = () => { try { return 1000 * readConfig().foryou.intervalSec; } catch { return 1000 * configDefaults().foryou.intervalSec; } };
// No check for a signed-out account (brook 2026-12-25): he handles accounts himself, and /account shows it.
export const CHECKS: Check[] = [
	// brook 12-06: a config.json edit that breaks the schema while Phi runs: the running processes keep the last good one; say what to fix.
	{ id: "config", run: () => { const p = configProblem(); return p ? { fail: `${p}; running sessions keep the last good config, a new one will not start` } : {}; } },
	{ id: "sources", run: async () => checkSources((await store()).sourceRows()) },
	{ id: "4u-model", run: async () => { const m = (await store()).getMeta("model_error"); return checkModel(m ? JSON.parse(m) : null); } },
	{ id: "4u-daemon", run: async () => checkDaemon({ tick: (await store()).getMeta("tick"), everyMs: roundMs(), wokeAt: readWakeMs() }) },
	{ id: "msgsync", run: () => checkMsgsync({ wokeAt: readWakeMs() }) },
	{ id: "lost-messages", run: () => checkLostMessages() },
	{ id: "old-versions", run: () => checkOldVersions() },
	{ id: "nightly", run: () => checkNights(nights()) },
	{ id: "pi-bump", run: () => checkPiBump(kvGet<Nightly | undefined>("nightly", undefined)) },
	{ id: "memory", run: () => checkMemory({ read: readMemory, state: () => kvGet<MemoryState | undefined>("health-memory", undefined), save: st => kvSet("health-memory", st) }) },
	{ id: "disk", run: () => checkDisk({ freeBytes: readFreeBytes, hints: started => diskHints(started), swapBytes: readSwapBytes, alerting: () => kvGet<boolean>("health-disk-alert", false) === true, save: a => kvSet("health-disk-alert", a) }) },
	{ id: "release", run: () => checkRelease({ fetchFails: fetchFails(), deployFailed: kvGet("relay-deploy-failed", ""), upgradeBroken: kvGet("release-upgrade-broken", ""), rolledBack: kvGet("release-rolled-back", "") }) },
	{ id: "release-checks", run: () => checkReleaseChecks({ last: kvGet("release-checked", undefined), wokeAt: readWakeMs(), fetchFails: fetchFails() }) },
];

export async function runChecks(checks: Check[] = CHECKS): Promise<Result[]> {
	const out: Result[] = [];
	for (const c of checks) {
		try { out.push({ id: c.id, ...await c.run() }); }
		catch (e) { out.push({ id: c.id, fail: `check ${c.id} failed to run: ${(e as Error).message}` }); }
	}
	return out;
}

/** Told at most once a day (brook 2026-12-24): their numbers move all the time. A release or nightly alert is news each time it changes. */
const DAILY = new Set(["memory", "disk"]);
type Deliver = (r: { to: string; from: string; key: string; text: string; fixed?: boolean; run?: string; daily?: boolean }) => Promise<unknown>;
const deliverDefault: Deliver = async r => (await import("../chat/alert.ts")).deliverAlert(r);

export async function applyResults(results: Result[], deliver: Deliver = deliverDefault, owners: () => Owners = readOwners): Promise<{ sent: string[] }> {
	const sent: string[] = [];
	let list: Owners;
	try { list = owners(); } catch { return { sent }; } // /health shows it in red (owners.ts ownersProblem)
	for (const x of results) {
		const to = x.repo ? repoOwner(list, x.repo) : checkOwner(list, x.id);
		if (x.skip || !to) continue;
		try {
			await deliver({ to, from: HEALTH, key: x.id, text: x.fail ?? "", ...(x.fail ? {} : { fixed: true }), ...(x.run ? { run: x.run } : {}), ...(x.repo || DAILY.has(x.id) ? { daily: true } : {}) });
			if (x.fail) sent.push(x.id);
		} catch { /* Owner may not be available yet; try again next run. */ }
	}
	return { sent };
}

/** One run, at most every `everyMs` across all Phi processes (phi.db kv health-run-at). */
export async function healthRun(o: { now?: Date; everyMs?: number; force?: boolean; folder?: string } = {}) {
	// A session still on a release that was deleted cannot start the background work: leave the turn to another one (2026-12-25: 36 lost runs a day).
	if (!existsSync(o.folder ?? dirname(fileURLToPath(import.meta.url)))) return undefined;
	const now = o.now ?? new Date(), last = Number(kvGet("health-run-at", 0)) || 0;
	if (!o.force && now.getTime() - last < (o.everyMs ?? 9 * 60_000)) return undefined;
	kvSet("health-run-at", now.getTime());
	await readGithubNights(devRepos(), now.getTime());
	const results = [...await runChecks(), ...checkLate(devRepos()), ...checkSessionMemory(now.getTime()), ...leftJobs(now.getTime())];
	for (const { source, night } of nights()) await trackNightly({ nightly: () => night }, source);
	// No list or switched off: /health shows it in red (owners.ts ownersProblem). Anything else is tried again at the next run.
	await handOutIssues().catch(e => { logAdd("health", { at: now.toISOString(), problem: `issues not handed out: ${(e as Error).message}` }); });
	// brook 12-19: /health dev's cache (dev.ts), refreshed here in the background; a failure leaves the last data.
	// Then the /health views are worked out from both and saved (saved-views.ts).
	void Promise.allSettled([import("./dev-store.ts").then(d => d.refreshDev()), indexRun()]).then(() => viewsRun()).catch(() => { /* tried again at the next tick */ });
	return { results, ...await applyResults(results) };
}

// `node plugins/health/runner.ts` runs it once now (and prints what it did).
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	const STAY_OPEN_MS = 1000; // any period works: it only keeps this command open, as its child processes do not
	// eslint-disable-next-line no-restricted-syntax -- a command, never in a session, so no /reload; cleared when the run ends.
	const up = setInterval(() => {}, STAY_OPEN_MS);
	void healthRun({ force: true }).finally(() => clearInterval(up)).then(r => console.log(JSON.stringify(r, null, 1))).catch(error => { console.error(error); process.exitCode = 1; });
}
