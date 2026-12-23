// Checks record failures and route owned alerts to their sessions, never to 4u.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { accounts, outcomes, type AccountOutcome } from "../account/accounts.ts";
import { kvGet, kvSet, logAdd } from "../core/phidb.ts";
import { configProblem, readConfig } from "../core/config.ts";
import { checkDisk, checkMemory, readFreeBytes, readMemory, readSwapBytes, type MemoryState } from "./resources.ts";
import { quietly } from "../core/stale.ts";
import { diskHints, indexRun } from "./child.ts";

export const HEALTH = "health";
/** `run`: the source run the result is about (the nightly's `at`); its alert is sent once per run, never reminded. */
export type Result = { id: string; fail?: string; skip?: boolean; run?: string };
export type Check = { id: string; run: () => Omit<Result, "id"> | Promise<Omit<Result, "id">> };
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

type NightlyFailure = { file: string; name: string; error?: string; culprit?: string };
export type Nightly = { ok?: boolean; text?: string; lastGreen?: string; failures?: NightlyFailure[]; flaky?: string[]; at?: string; quarantined?: string[]; bump?: { from: string; to: string; kept: boolean; revertError?: string } };

// Issue #204: a red nightly reached only the owner session; no issue was opened and a file red night after night was not
// noticed (flow-ui-net-pixels: red on five of six nights, 12-15 to 12-20). Rule: each file red in a nightly gets one issue
// (title = the file), commented on every further red night; a file red on 2 nights within 7 days is told to the owner and
// the lead, saying how many nights. A file that failed and passed when rerun alone counts as a red night when it was red
// on an earlier night that week. Each night is written once: the state row records the night its issue was written
// (`written`) and the night its repeat was told (`told`), saved after every step, so a failed call repeats nothing.
// 2026-12-24: a session restarted between creating an issue and saving its number. So GitHub is asked first: the oldest open
// issue with the file's title is the file's issue, and one that already carries this night gets nothing more.
type OpenIssue = { number: number; title: string; body: string };
type NightlyIssueRow = { file: string; issue?: number; nights: string[]; written?: string; told?: string };
type NightlyIssueState = NightlyIssueRow[];
type NightlyIssueIo = {
	openIssues: () => Promise<OpenIssue[]>;
	load: () => NightlyIssueState; save: (state: NightlyIssueState) => void;
	upsert: (u: { file: string; issue?: number; body: string }) => Promise<number>;
	escalate: (r: { file: string; issue: number; nights: string[]; day: string }) => Promise<void>;
};
const WEEK_MS = 7 * 86_400_000;
/** The night's plan: the state with tonight added, and per red file its issue text and whether it is a repeat. */
export function nightlyIssueUpdates(n: Nightly, previous: NightlyIssueState = []) {
	const day = n.at ?? "", state = previous.map(r => ({ ...r })), cutoff = Date.parse(day) - WEEK_MS;
	const inWeek = (r: NightlyIssueRow) => r.nights.filter(x => Date.parse(x) >= cutoff);
	const rerun = (n.flaky ?? []).filter(file => state.some(r => r.file === file && inWeek(r).some(x => x !== day)));
	const failures = [...(n.ok ? [] : n.failures ?? []), ...rerun.map(file => ({ file, name: "failed, then passed when rerun alone" } as NightlyFailure))];
	if (!day) return { day, state: previous, files: [] };
	const files = [...new Set(failures.map(f => f.file))].map(file => {
		let row = state.find(r => r.file === file);
		if (!row) state.push(row = { file, nights: [] });
		row.nights = [...new Set([...inWeek(row), day])].sort();
		const lines = failures.filter(f => f.file === file).map(f => `- ${f.name}${f.error ? `: ${f.error}` : ""}${f.culprit ? ` (culprit: ${f.culprit})` : ""}`);
		return { file, body: `Red in the nightly of ${day}.\n${lines.join("\n")}`, repeat: row.nights.length >= 2 };
	});
	return { day, state, files };
}

/** Write tonight's plan: one issue create or comment per file, one repeat alert per file, each at most once per night. */
async function syncNightlyIssues(n: Nightly, io: NightlyIssueIo) {
	const plan = nightlyIssueUpdates(n, io.load());
	const open = plan.files.length ? (await io.openIssues()).sort((a, b) => a.number - b.number) : [];
	for (const f of plan.files) {
		const row = plan.state.find(r => r.file === f.file)!;
		if (row.written !== plan.day) {
			const found = open.find(i => i.title === f.file), issue = found?.number ?? row.issue;
			row.issue = found?.body.includes(`Red in the nightly of ${plan.day}.`) ? found.number : await io.upsert({ file: f.file, issue, body: f.body });
			row.written = plan.day; io.save(plan.state);
		}
		if (f.repeat && row.told !== plan.day) { await io.escalate({ file: f.file, issue: row.issue!, nights: row.nights, day: plan.day }); row.told = plan.day; io.save(plan.state); }
	}
	return plan.state;
}

const NIGHTLY_ISSUES = "health-nightly-issues", NIGHTLY_ISSUES_AT = "health-nightly-issues-at", NIGHTLY_ISSUES_BEGUN = "health-nightly-issues-begun";
/** The repo the nightly's issues go to: config knobs.dev.issueRepo (PHI_HEALTH_REPO overrides). Unset = no issue is written (the failure stays in the local
 *  health log), so nightly logs can never land in a public repo by default. */
export const issueRepo = (): string | undefined => {
	const env = process.env.PHI_HEALTH_REPO?.trim();
	if (env) return env;
	try { return (readConfig().knobs as unknown as { dev?: { issueRepo?: string } }).dev?.issueRepo; } catch { return undefined; }
};
const ghJson = (args: string[]) => new Promise<unknown>((resolve, reject) => execFile("gh", args, { encoding: "utf8", timeout: 30_000, maxBuffer: 64 << 20 }, quietly((error: Error | null, stdout: string) => { try { if (error) throw error; resolve(JSON.parse(stdout)); } catch (e) { reject(e as Error); } })));
/** GitHub's issue pages as rows; its issue list holds pull requests too. */
export const openIssueRows = (pages: (Omit<OpenIssue, "body"> & { body: string | null; pull_request?: unknown })[][]): OpenIssue[] =>
	pages.flat().filter(i => !i.pull_request).map(i => ({ number: i.number, title: i.title, body: i.body ?? "" }));
/** The list, not the search: the search index lags behind an issue just created. */
async function readOpenIssues(repo = issueRepo()): Promise<OpenIssue[]> {
	if (!repo) throw new Error("knobs.dev.issueRepo is not set");
	return openIssueRows(await ghJson(["api", "--paginate", "--slurp", `repos/${repo}/issues?state=open&per_page=100`]) as Parameters<typeof openIssueRows>[0]);
}
async function upsertIssue(u: { file: string; issue?: number; body: string }, repo = issueRepo()): Promise<number> {
	if (!repo) throw new Error("knobs.dev.issueRepo is not set");
	if (u.issue) { await ghJson(["api", "--method", "POST", `repos/${repo}/issues/${u.issue}/comments`, "-f", `body=${u.body}`, "--jq", ".id"]); return u.issue; }
	const n = Number(await ghJson(["api", "--method", "POST", `repos/${repo}/issues`, "-f", `title=${u.file}`, "-f", `body=${u.body}`, "--jq", ".number"]));
	if (!Number.isInteger(n)) throw new Error(`gh gave no issue number for ${u.file}`);
	return n;
}
/** The repeat goes to the owner and to the lead: the area meta, as builds.ts routes an alert (recipients). */
async function tellRepeat(r: { file: string; issue: number; nights: string[]; day: string }, repo = issueRepo()) {
	if (!repo) return;
	const lead = await (await import("./builds.ts")).recipients({ repo, kind: "nightly-repeat", text: "" }, async () => ({}));
	const text = `${r.file} was red in ${r.nights.length} nightlies within 7 days (${r.nights.map(x => x.slice(0, 10)).join(", ")}); a pass when rerun alone does not close it. https://github.com/${repo}/issues/${r.issue}`;
	for (const to of new Set([OWNER.nightly, ...lead])) await deliverDefault({ to, from: HEALTH, key: `nightly-repeat:${r.file}`, text, run: r.day });
}
type TrackIo = NightlyIssueIo & { repo: () => string | undefined; nightly: () => Nightly | undefined; done: () => string; markDone: (at: string) => void; begun: () => string; markBegun: (at: string) => void; log: (problem: string) => void };
const trackIo = (): TrackIo => ({
	repo: issueRepo,
	nightly: () => kvGet<Nightly | undefined>("nightly", undefined), done: () => kvGet<string>(NIGHTLY_ISSUES_AT, ""), markDone: at => { kvSet(NIGHTLY_ISSUES_AT, at); },
	begun: () => kvGet<string>(NIGHTLY_ISSUES_BEGUN, ""), markBegun: at => { kvSet(NIGHTLY_ISSUES_BEGUN, at); },
	openIssues: () => readOpenIssues(),
	load: () => kvGet<NightlyIssueState>(NIGHTLY_ISSUES, []), save: state => { kvSet(NIGHTLY_ISSUES, state); },
	upsert: u => upsertIssue(u), escalate: r => tellRepeat(r), log: problem => { logAdd("health", { at: new Date().toISOString(), problem }); },
});
/** One nightly run (its `at`) is tracked once; a failed call is logged and the rest is tried again at the next tick.
 *  A red night on a reverted pi is the pi bump's failure (checkPiBump), not the tests'. -> whether it tracked the run. */
export async function trackNightly(over: Partial<TrackIo> = {}): Promise<boolean> {
	const io = { ...trackIo(), ...over }, n = io.nightly();
	if (!n?.at || n.at === io.done() || (n.bump && !n.bump.kept)) return false;
	if (!io.repo()) { io.log("nightly issues not written: knobs.dev.issueRepo is not set (the failures stay in this log)"); io.markDone(n.at); return false; }
	// Still begun and not done: that run's process ended before it could log anything.
	if (io.begun() === n.at) {
		const { files } = nightlyIssueUpdates(n, io.load()), written = io.load().filter(r => r.written === n.at).length;
		io.log(`nightly issues: the last run was cut off after ${written} of ${files.length} files; going on with the rest`);
	}
	io.markBegun(n.at);
	try { await syncNightlyIssues(n, io); io.markDone(n.at); return true; }
	catch (e) { io.markBegun(""); io.log(`nightly issues not written, trying again: ${(e as Error).message}`); return false; }
}
/** Last night's full run (kv nightly, written by scripts/nightly.mjs). No record yet = skip. */
export function checkNightly(n: Nightly | undefined) {
	if (!n || n.ok === undefined) return { skip: true };
	const q = n.quarantined?.length ? `${n.quarantined.length} test file${n.quarantined.length === 1 ? "" : "s"} quarantined (flaky twice in 7 days): ${n.quarantined.join(", ")}; fix and remove from tests/quarantine.json` : "";
	if (!n.ok && n.bump && !n.bump.kept) return {}; // a red night on a new pi is the pi bump's failure, not the tests'
	const run = n.at ? { run: n.at } : {};
	return !n.ok ? { fail: `nightly: ${n.text || "red, see ~/.phi/logs/nightly.log"}${q ? `; ${q}` : ""}`, ...run } : q ? { fail: `nightly: ${q}`, ...run } : {};
}
/** The nightly's pi auto-update: a newer pi that broke tests was reverted. */
export function checkPiBump(n: Nightly | undefined) {
	if (!n || n.ok === undefined) return { skip: true };
	const b = n.bump;
	if (!b || b.kept) return {};
	return { fail: `pi ${b.to} broke tests; staying on ${b.from} (see ~/.phi/logs/nightly.log)${b.revertError ? `; the revert failed: ${b.revertError}` : ""}`, ...(n.at ? { run: n.at } : {}) };
}

/** phi release: git fetch failing in a row, or the relay deploy given up for a sha (scripts/release.mjs records both). */
// brook 2026-12-21 (dev-loop): a broken upgrade check (kv release-upgrade-broken, set by the base's release.mjs, cleared
// when one passes) went unseen 51 times: its 4u add was refused. It is part of this check now.
export function checkRelease(o: { fetchFails: number; deployFailed: unknown; upgradeBroken?: unknown }, fetchAlertAt = 5, tries = 3) {
	const d = o.deployFailed && typeof o.deployFailed === "object" ? o.deployFailed as { sha?: string; tries?: number } : undefined;
	const u = o.upgradeBroken && typeof o.upgradeBroken === "object" ? o.upgradeBroken as { sha?: string; why?: string } : undefined;
	const parts = [o.fetchFails >= fetchAlertAt ? `git fetch failed ${o.fetchFails} times in a row, nothing new goes live (check the proxy: mls net)` : "",
		d && (d.tries ?? 0) >= tries ? `the relay did not deploy for ${d.sha} after ${d.tries} tries; the phone gets an older build (node scripts/deploy-relay.mjs)` : "",
		u ? `the upgrade check is broken (${u.why ?? "no reason"}); ${u.sha} went live without it` : ""].filter(Boolean);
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
	{ id: "memory", run: () => checkMemory({ read: readMemory, state: () => kvGet<MemoryState | undefined>("health-memory", undefined), save: st => kvSet("health-memory", st) }) },
	{ id: "disk", run: () => checkDisk({ freeBytes: readFreeBytes, hints: started => diskHints(started), swapBytes: readSwapBytes, alerting: () => kvGet<boolean>("health-disk-alert", false) === true, save: a => kvSet("health-disk-alert", a) }) },
	{ id: "release", run: () => checkRelease({ fetchFails: Number(kvGet("release-fetch-fails", "0")) || 0, deployFailed: kvGet("relay-deploy-failed", ""), upgradeBroken: kvGet("release-upgrade-broken", "") }) },
];

export async function runChecks(checks: Check[] = CHECKS): Promise<Result[]> {
	const out: Result[] = [];
	for (const c of checks) {
		try { out.push({ id: c.id, ...await c.run() }); }
		catch (e) { out.push({ id: c.id, fail: `check ${c.id} failed to run: ${(e as Error).message}` }); }
	}
	return out;
}

export const OWNER: Record<string, string> = { nightly: "phi", "pi-bump": "phi", release: "phi", memory: "hub", disk: "hub" };
type Deliver = (r: { to: string; from: string; key: string; text: string; fixed?: boolean; run?: string }) => Promise<unknown>;
const deliverDefault: Deliver = async r => (await import("../chat/alert.ts")).deliverAlert(r);

export async function applyResults(results: Result[], deliver: Deliver = deliverDefault): Promise<{ sent: string[] }> {
	const sent: string[] = [];
	for (const x of results) {
		const to = OWNER[x.id];
		if (x.skip || !to) continue;
		try {
			await deliver({ to, from: HEALTH, key: x.id, text: x.fail ?? "", ...(x.fail ? {} : { fixed: true }), ...(x.run ? { run: x.run } : {}) });
			if (x.fail) sent.push(x.id);
		} catch { /* Owner may not be available yet; try again next run. */ }
	}
	return { sent };
}

/** One run, at most every `everyMs` across all Phi processes (phi.db kv health-run-at). */
export async function healthRun(o: { now?: Date; everyMs?: number; force?: boolean } = {}) {
	const now = o.now ?? new Date(), last = Number(kvGet("health-run-at", 0)) || 0;
	if (!o.force && now.getTime() - last < (o.everyMs ?? 9 * 60_000)) return undefined;
	kvSet("health-run-at", now.getTime());
	const results = await runChecks();
	await trackNightly();
	// Issue #195: a released package whose phi pin is behind phi main gets one auto-merge bump PR (pin-bump.ts); a failure is logged there.
	// It runs in its own process and is not awaited: the alerts below do not wait for git and GitHub.
	void import("./pin-bump.ts").then(b => b.pinBumpRun()).catch(() => { /* tried again at the next tick */ });
	// brook 12-19: /health dev's cache (dev.ts), refreshed here in the background; a failure leaves the last data.
	void import("./dev-store.ts").then(d => d.refreshDev()).catch(() => {});
	void indexRun().catch(() => { /* tried again at the next tick */ });
	return { results, ...await applyResults(results) };
}

// `node plugins/health/runner.ts` runs it once now (and prints what it did).
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	const STAY_OPEN_MS = 1000; // any period works: it only keeps this command open, as its child processes do not
	// eslint-disable-next-line no-restricted-syntax -- a command, never in a session, so no /reload; cleared when the run ends.
	const up = setInterval(() => {}, STAY_OPEN_MS);
	void healthRun({ force: true }).finally(() => clearInterval(up)).then(r => console.log(JSON.stringify(r, null, 1))).catch(error => { console.error(error); process.exitCode = 1; });
}
