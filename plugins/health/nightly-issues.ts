// The nightly's red files (a repo's night on GitHub, github-nightly.ts, or phi's Mac night, kv `nightly`): one GitHub issue per file, and an owner
// for each file the night hands out.
// Issue #204: a red nightly reached only the owner session; no issue was opened and a file red night after night was not
// noticed (flow-ui-net-pixels: red on five of six nights, 12-15 to 12-20). Rule: each file red in a nightly gets one issue
// (title = the file, "pix: <file>" for this repo's; an older "pi-x: <file>" is the same issue), commented on every further red night and reopened when it was closed. A
// file that passed when rerun alone counts as a red night when it was red on an earlier night that week.
// tools 2026-12-25 (nightly owners): each file of `handout` (at most 2 a night) goes as one chat task to the live session
// that opened the culprit's PR, else to the repo's owner (owners.ts). A new break still open 2 nights later is told to the lead, once.
// tools 2026-12-27: #162 was fixed within an hour and stayed open, so the lead was told of it. A break's issue is closed after 2 whole nights in
// a row of its repo without the file; one is not enough (flow-ui-net-pixels was red every other night). A file that passed last is not told.
// Each night is written once: the row records the night its issue was written (`written`) and handed out (`tasked`), saved
// after every step, so a failed call repeats nothing.
// 2026-12-24: a session restarted between creating an issue and saving its number. So GitHub is asked first: the oldest open
// issue with the file's title is the file's issue, and one that already carries this night gets nothing more.
import { execFile } from "node:child_process";
import { kvGet, kvSet, logAdd } from "../shared/phidb.ts";
import { readKnobs } from "../shared/config.ts";
import { quietly } from "../shared/stale.ts";
import { isPix, repoNames, type DevRepo } from "./dev-repos.ts";
import type { GithubNight } from "./github-nightly.ts";
import { ifStuck, readOwners, repoOwner, type Owners } from "./owners.ts";

const HEALTH = "health"; // runner.ts HEALTH; not imported (runner imports this file)
type Culprit = { sha?: string; pr?: number; title?: string; unknown?: string };
type NightlyFailure = { file: string; name: string; error?: string; culprit?: string };
type Handout = { repo: string; file: string; kind: "break" | "flaky"; at?: string; culprit?: Culprit };
type PackageNight = { name: string; code: number; sha?: string; failed?: string[]; breaks?: string[]; known?: { file: string }[] };
/** `problem`: `text` is about a red that names no file, also when other files are red. `whole`: the repos whose every test file ran (GitHub). */
export type Nightly = { ok?: boolean; seed?: number; text?: string; problem?: boolean; lastGreen?: string; failures?: NightlyFailure[]; known?: { file: string }[]; flaky?: string[]; at?: string; packages?: PackageNight[]; handout?: Handout[]; whole?: string[]; bump?: { from: string; to: string; kept: boolean; url?: string; why?: string } };

/** The repos a night tests, by its name for them ("phi", "pix" or "pi-x", or phi's Mac night's "personal" for it): title prefix, /health name (its owner: owners.ts), rerun. */
const REPOS: Record<string, { prefix: string; name: string; rerun: (file: string) => string }> = {
	phi: { prefix: "", name: "phi", rerun: file => `node --import ./tests/helpers/hermetic.mjs --test ${file}` },
	pix: { prefix: "pix: ", name: "pix", rerun: file => `node scripts/test.mjs --browser ${file}` },
};
for (const name of ["personal", ...repoNames("pix")]) REPOS[name] = REPOS.pix!;
/** A title written before the repo's rename, in today's form. */
const today = (title: string) => title.replace(/^pi-x: /, REPOS.pix!.prefix);
const titleOf = (repo: string, file: string) => `${REPOS[repo]?.prefix ?? `${repo}: `}${file}`;
const isOf = (repo: string, title: string) => { const prefix = titleOf(repo, ""); return prefix ? title.startsWith(prefix) : !/^[\w.-]+: /.test(title); };
/** The repos this night ran to the end. phi's Mac night says so only by being green. */
const wholeRepos = (n: Nightly): string[] => n.whole ?? [...(n.ok ? ["phi"] : []), ...(n.packages ?? []).filter(p => p.code === 0).map(p => p.name)];

/** One night and where it is from: a repo's slug (GitHub), or "" for phi's Mac night. */
export type NightSource = { source: string; night: Nightly };
function fromGithub(repo: string, g: GithubNight): Nightly {
	const title = (file: string) => titleOf(repo, file), name = `red at ${g.sha?.slice(0, 7) ?? "an unknown commit"}; the output is in ${g.url}`;
	return { ok: g.ok, at: g.at, whole: g.problem ? [] : [repo], ...(g.seed === undefined ? {} : { seed: g.seed }), failures: g.breaks.map(file => ({ file: title(file), name })), flaky: g.flaky.map(title), known: g.known.map(k => ({ file: title(k.file) })),
		handout: g.handout.map(file => ({ repo, file, kind: "break" })), ...(g.problem ? { problem: true, text: `${repo}: ${g.problem}, ${g.url}` } : {}) };
}
/** phi's Mac night without the pi-x suite it also runs; that suite's part of the text ends at the next package's. */
function withoutPiX(n: Nightly): Nightly {
	if (!n.packages?.some(p => p.name === "personal")) return n;
	const text = (n.text ?? "").replace(/(?:^|; )package personal\b.*?(?=; package |$)/s, "").replace(/^; /, "");
	return { ...n, ok: n.ok || !text, text, packages: n.packages.filter(p => p.name !== "personal"), handout: (n.handout ?? []).filter(h => h.repo !== "personal") };
}
/** Every repo's night, each once. phi's Mac night (`mac`) counts until phi has one on GitHub, its pi-x part until pi-x has. */
export function nightSources(repos: DevRepo[], github: (slug: string) => GithubNight | undefined, mac: Nightly | undefined): NightSource[] {
	const found = repos.flatMap(r => { const g = github(r.slug); return g ? [{ name: r.name, source: r.slug, night: fromGithub(r.name, g) }] : []; });
	const has = (name: string) => found.some(f => f.name === name), out: NightSource[] = found.map(({ source, night }) => ({ source, night }));
	if (mac && !has("phi")) out.push({ source: "", night: found.some(f => isPix(f.name)) ? withoutPiX(mac) : mac });
	return out;
}

type OpenIssue = { number: number; title: string; body: string };
/** `file`: the issue's title. `since`: the first night of the break its open issue is about; `told`: when the lead heard of it; `passed`: the first whole night without it since it was last red. */
type NightlyIssueRow = { file: string; issue?: number; nights: string[]; written?: string; tasked?: string; since?: string; told?: string; passed?: string };
type NightlyIssueState = NightlyIssueRow[];
type NightlyIssueIo = {
	openIssues: () => Promise<OpenIssue[]>;
	load: () => NightlyIssueState; save: (state: NightlyIssueState) => void;
	upsert: (u: { file: string; issue?: number; reopen?: boolean; body: string }) => Promise<number>;
	close: (issue: number, body: string) => Promise<void>;
	assign: (h: Handout & { title: string; issue: number; day: string }) => Promise<void>;
	stillOpen: (rows: { file: string; issue: number }[], day: string) => Promise<void>;
};
const WEEK_MS = 7 * 86_400_000, TWO_NIGHTS_MS = 1.5 * 86_400_000; // a night ends at a slightly different time each day
/** Notes in each row whether it passed tonight. -> the breaks that passed on 2 whole nights in a row. */
function fixedBreaks(state: NightlyIssueState, red: Set<string>, whole: string[], day: string) {
	const fixed: { file: string; body: string }[] = [];
	for (const row of state) {
		if (red.has(row.file)) delete row.passed;
		else if (row.since && whole.some(repo => isOf(repo, row.file))) {
			if (row.passed && row.passed < day) fixed.push({ file: row.file, body: `Not red in the nightlies of ${row.passed} and ${day}: closed. It is opened again when the file is red.` });
			row.passed ??= day;
		}
	}
	return fixed;
}
/** The night's plan: the state with tonight added, per red file its issue text and whether it is a new break, and the breaks that are `fixed`. */
export function nightlyIssueUpdates(n: Nightly, previous: NightlyIssueState = []) {
	const day = n.at ?? "", state = previous.map(r => ({ ...r, file: today(r.file) })), cutoff = Date.parse(day) - WEEK_MS;
	const inWeek = (r: NightlyIssueRow) => r.nights.filter(x => Date.parse(x) >= cutoff);
	if (!day) return { day, state: previous, files: [], fixed: [] };
	const packages = n.packages ?? [], handout = n.handout ?? [];
	const breaks: NightlyFailure[] = [...(n.ok ? [] : n.failures ?? []), ...packages.flatMap(p => (p.breaks ?? p.failed ?? []).map(file => ({ file: titleOf(p.name, file), name: `red at ${p.sha ?? "an unknown commit"}; the output is in ~/.phi/logs/nightly.log` })))];
	const known = [...(n.known ?? []).map(k => k.file), ...packages.flatMap(p => (p.known ?? []).map(k => titleOf(p.name, k.file)))], passed = [...n.flaky ?? [], ...known];
	const handed = handout.filter(h => h.kind === "flaky").map(h => titleOf(h.repo, h.file));
	const flaky = [...new Set([...handed, ...passed.filter(file => state.some(r => r.file === file && inWeek(r).some(x => x !== day)))])];
	const failures = [...breaks, ...flaky.map(file => ({ file, name: known.includes(file) ? "failed; it is in quarantine as flaky" : "failed, then passed when rerun alone" } as NightlyFailure))];
	const files = [...new Set(failures.map(f => f.file))].map(file => {
		let row = state.find(r => r.file === file);
		if (!row) state.push(row = { file, nights: [] });
		row.nights = [...new Set([...inWeek(row), day])].sort();
		const lines = failures.filter(f => f.file === file).map(f => `- ${f.name}${f.error ? `: ${f.error}` : ""}${f.culprit ? ` (culprit: ${f.culprit})` : ""}`);
		return { file, body: `Red in the nightly of ${day}.\n${lines.join("\n")}${n.seed === undefined ? "" : `\nThe property tests ran with PHI_FC_SEED=${n.seed}.`}`, isBreak: breaks.some(b => b.file === file) };
	});
	const fixed = fixedBreaks(state, new Set([...failures.map(f => f.file), ...passed]), wholeRepos(n), day);
	return { day, state, files, fixed };
}

type Plan = ReturnType<typeof nightlyIssueUpdates>;
const rowOf = (plan: Plan, file: string) => plan.state.find(r => r.file === file)!;

/** One issue per red file: created, commented on, or reopened when it was closed. */
async function writeIssues(plan: Plan, open: OpenIssue[], io: NightlyIssueIo) {
	for (const f of plan.files) {
		const row = rowOf(plan, f.file);
		if (row.written === plan.day) continue;
		const found = open.find(i => today(i.title) === f.file), issue = found?.number ?? row.issue;
		if (!found) { delete row.since; delete row.told; } // a new or reopened issue is a new break
		if (f.isBreak) row.since ??= plan.day;
		const written = found?.body.includes(`Red in the nightly of ${plan.day}.`);
		row.issue = written ? found!.number : await io.upsert({ file: f.file, issue, ...(issue && !found ? { reopen: true } : {}), body: f.body });
		row.written = plan.day; io.save(plan.state);
	}
}

/** The issues of the breaks that are fixed, closed unless someone did it already. */
async function closeFixed(plan: Plan, open: OpenIssue[], io: NightlyIssueIo) {
	for (const f of plan.fixed) {
		const row = rowOf(plan, f.file);
		if (open.some(i => i.number === row.issue)) await io.close(row.issue!, f.body);
		delete row.since; delete row.told; delete row.passed; io.save(plan.state);
	}
}

/** The handed-out files, each to its owner. */
async function handOut(plan: Plan, handout: Handout[], io: NightlyIssueIo) {
	for (const h of handout) {
		const title = titleOf(h.repo, h.file), row = rowOf(plan, title);
		if (row.tasked === plan.day) continue;
		await io.assign({ ...h, title, issue: row.issue!, day: plan.day });
		row.tasked = plan.day; io.save(plan.state);
	}
}

/** The breaks whose issue is still open 2 nights later, to the lead, once; not one that has passed since. */
async function tellLate(plan: Plan, open: OpenIssue[], io: NightlyIssueIo) {
	const late = plan.state.filter(r => r.since && !r.told && !r.passed && open.some(i => i.number === r.issue) && Date.parse(plan.day) - Date.parse(r.since) > TWO_NIGHTS_MS);
	if (!late.length) return;
	await io.stillOpen(late.map(r => ({ file: r.file, issue: r.issue! })), plan.day);
	for (const r of late) r.told = plan.day;
	io.save(plan.state);
}

/** Write tonight's plan. Each step at most once per night. */
async function syncNightlyIssues(n: Nightly, io: NightlyIssueIo) {
	const plan = nightlyIssueUpdates(n, io.load()), waiting = plan.state.some(r => r.since && !r.told);
	io.save(plan.state);
	const open = plan.files.length || plan.fixed.length || waiting ? (await io.openIssues()).sort((a, b) => a.number - b.number) : [];
	await writeIssues(plan, open, io);
	await closeFixed(plan, open, io);
	await handOut(plan, n.handout ?? [], io);
	await tellLate(plan, open, io);
}

const NIGHTLY_ISSUES = "health-nightly-issues", NIGHTLY_ISSUES_AT = "health-nightly-issues-at", NIGHTLY_ISSUES_BEGUN = "health-nightly-issues-begun";
/** The repo the nightly's issues go to: config knobs.dev.issueRepo (PHI_HEALTH_REPO overrides). Unset = no issue is written (the failure stays in the local
 *  health log), so nightly logs can never land in a public repo by default. */
export const issueRepo = (): string | undefined => {
	const env = process.env.PHI_HEALTH_REPO?.trim();
	if (env) return env;
	return readKnobs().dev.issueRepo;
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
async function upsertIssue(u: { file: string; issue?: number; reopen?: boolean; body: string }, repo = issueRepo()): Promise<number> {
	if (!repo) throw new Error("knobs.dev.issueRepo is not set");
	if (u.issue) {
		if (u.reopen) await ghJson(["api", "--method", "PATCH", `repos/${repo}/issues/${u.issue}`, "-f", "state=open", "--jq", ".number"]);
		await ghJson(["api", "--method", "POST", `repos/${repo}/issues/${u.issue}/comments`, "-f", `body=${u.body}`, "--jq", ".id"]); return u.issue;
	}
	const n = Number(await ghJson(["api", "--method", "POST", `repos/${repo}/issues`, "-f", `title=${u.file}`, "-f", `body=${u.body}`, "--jq", ".number"]));
	if (!Number.isInteger(n)) throw new Error(`gh gave no issue number for ${u.file}`);
	return n;
}

async function closeIssue(issue: number, body: string, repo = issueRepo()): Promise<void> {
	if (!repo) throw new Error("knobs.dev.issueRepo is not set");
	await ghJson(["api", "--method", "POST", `repos/${repo}/issues/${issue}/comments`, "-f", `body=${body}`, "--jq", ".id"]);
	await ghJson(["api", "--method", "PATCH", `repos/${repo}/issues/${issue}`, "-f", "state=closed", "--jq", ".number"]);
}

type Deliver = (r: { to: string; from: string; key: string; text: string; run?: string }) => Promise<unknown>;
const deliverDefault: Deliver = async r => (await import("../chat/alert.ts")).deliverAlert(r);
/** The live session that opened the culprit's PR (builds.ts recordPrOwner), or undefined. */
async function prSession(repo: string, pr?: number): Promise<string | undefined> {
	if (!pr) return undefined;
	const slug = (await import("./dev-store.ts")).devRepos().find(r => repoNames(REPOS[repo]?.name ?? repo).includes(r.name))?.slug;
	const session = slug && kvGet<string | undefined>(`pr-owner:${slug.toLowerCase()}#${pr}`, undefined);
	if (!session) return undefined;
	const { isLive, nameOfSession } = await import("../chat/chat.ts"), name = nameOfSession(session);
	return name && isLive(name) ? name : undefined;
}
const culpritText = (c?: Culprit) => c?.sha ? `${c.pr ? `#${c.pr}` : c.sha.slice(0, 7)}${c.title ? ` (${c.title})` : ""}` : `unknown${c?.unknown ? ` (${c.unknown})` : ""}`;
/** The one task message: what broke, the evidence and the limits (tools 12-25). */
export function taskText(h: Handout & { title: string; issue: number }, issues: string, stuck: string): string {
	return [h.kind === "break" ? `${h.title} broke in the nightly; culprit: ${culpritText(h.culprit)}.` : `${h.title} is flaky${h.at ? `, in quarantine since ${h.at}` : ""}; make it reliable and remove its entry from tests/quarantine.json.`,
		`Issue: https://github.com/${issues}/issues/${h.issue}. Rerun: ${REPOS[h.repo]?.rerun(h.file) ?? h.file}.`,
		"Limits: a failing test first, the normal gate, never skip, loosen or delete a test.",
		`Put "Fixes ${issues}#${h.issue}" in the PR or commit. If you are on brook's work, start one worker for it. ${stuck}`].join(" ");
}
/** One handed-out file to its owner; a session that cannot be reached or started leaves it to the lead. Without an owners list it throws: the task waits for the next tick. */
export async function assignTask(h: Handout & { title: string; issue: number; day: string }, o: { issues?: string; deliver?: Deliver; prSession?: typeof prSession; owners?: Owners } = {}): Promise<void> {
	const issues = o.issues ?? issueRepo(), deliver = o.deliver ?? deliverDefault;
	if (!issues) return;
	const owners = o.owners ?? readOwners(), { lead } = owners;
	const owner = await (o.prSession ?? prSession)(h.repo, h.culprit?.pr) ?? repoOwner(owners, REPOS[h.repo]?.name ?? h.repo);
	const alert = { from: HEALTH, key: `nightly-task:${h.title}`, text: taskText(h, issues, ifStuck(owners, owner)), run: h.day };
	try { await deliver({ to: owner, ...alert }); }
	catch (e) { if (owner === lead) throw e; await deliver({ to: lead, ...alert, text: `${owner} could not be started (${(e as Error).message}). ${alert.text}` }); }
}
async function tellStillOpen(rows: { file: string; issue: number }[], day: string, repo = issueRepo()) {
	await deliverDefault({ to: readOwners().lead, from: HEALTH, key: "nightly-still-open", run: day, text: `still open 2 nights after the nightly found it: ${rows.map(r => `${r.file} https://github.com/${repo}/issues/${r.issue}`).join("; ")}` });
}

type TrackIo = NightlyIssueIo & { repo: () => string | undefined; nightly: () => Nightly | undefined; done: () => string; markDone: (at: string) => void; begun: () => string; markBegun: (at: string) => void; log: (problem: string) => void };
/** `source`: NightSource.source; each has its own "done" and "begun" mark. */
const markKey = (key: string, source: string) => source ? `${key}:${source.toLowerCase()}` : key;
const trackIo = (source: string): TrackIo => ({
	repo: issueRepo,
	nightly: () => kvGet<Nightly | undefined>("nightly", undefined), done: () => kvGet<string>(markKey(NIGHTLY_ISSUES_AT, source), ""), markDone: at => { kvSet(markKey(NIGHTLY_ISSUES_AT, source), at); },
	begun: () => kvGet<string>(markKey(NIGHTLY_ISSUES_BEGUN, source), ""), markBegun: at => { kvSet(markKey(NIGHTLY_ISSUES_BEGUN, source), at); },
	openIssues: () => readOpenIssues(),
	load: () => kvGet<NightlyIssueState>(NIGHTLY_ISSUES, []), save: state => { kvSet(NIGHTLY_ISSUES, state); },
	upsert: u => upsertIssue(u), close: (issue, body) => closeIssue(issue, body), assign: h => assignTask(h), stillOpen: (rows, day) => tellStillOpen(rows, day), log: problem => { logAdd("health", { at: new Date().toISOString(), problem }); },
});
/** One nightly run (its `at`) is tracked once; a failed call is logged and the rest is tried again at the next tick.
 *  A reverted pi bump changes nothing here: the failures are from main as pinned, run before the bump. -> whether it tracked the run. */
export async function trackNightly(over: Partial<TrackIo> = {}, source = ""): Promise<boolean> {
	const io = { ...trackIo(source), ...over }, n = io.nightly();
	if (!n?.at || n.at === io.done()) return false;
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
