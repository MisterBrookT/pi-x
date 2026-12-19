// /health dev (brook 12-19): one row per repo (CI, PRs, commits on main, nightly, main red since) and /health <repo>.
// Sources: `gh run list`, `gh pr list`, `gh api .../commits` (no local paths needed), phi's nightly from kv `nightly`
// (scripts/nightly.mjs) and ~/.phi/logs/nightly.log. The health runner refreshes the raw data into kv `health-dev`
// in the background (refreshDev); /health only reads that cache, so it opens at once and shows the cache's age.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../core/config.ts";
import { quietly } from "../core/stale.ts";
import { kvGet, kvSet } from "../core/phidb.ts";
import { DEV_REPOS, type DevRepo } from "./config.ts";
import { ago, dur, median, quantile, spark, type Section } from "./view.ts";

const DAY = 86400_000;
const DEV_KEY = "health-dev";
export type Run = { databaseId?: number; workflowName: string; headBranch: string; status: string; conclusion: string; createdAt: string; updatedAt: string; startedAt?: string; event?: string };
type Pr = { number: number; title: string; createdAt: string; mergedAt?: string | null; state: string };
type Commit = { at: string };
export type Nightly = { at: number; ok: boolean; ms?: number; failed: string[] };
export type RepoData = { runs: Run[]; prs: Pr[]; commits: Commit[]; nightly?: Nightly; error?: string };
export type DevCache = { at: number; repos: Record<string, RepoData> };

export const devRepos = (): DevRepo[] => { try { return (readConfig().knobs as unknown as { dev?: { repos: DevRepo[] } }).dev?.repos ?? DEV_REPOS; } catch { return DEV_REPOS; } };

const t = (s: string | null | undefined) => s ? Date.parse(s) : NaN;
const runMs = (r: Run) => t(r.updatedAt) - t(r.startedAt ?? r.createdAt);
const red = (r: Run) => r.status === "completed" && ["failure", "timed_out", "startup_failure"].includes(r.conclusion);
const green = (r: Run) => r.status === "completed" && r.conclusion === "success";
const isNightly = (r: Run) => /nightly/i.test(r.workflowName);
const dot = (r: Run) => r.status !== "completed" ? "◌" : green(r) ? "●" : red(r) ? "✗" : "○";
const newest = (a: Run[]) => [...a].sort((x, y) => t(y.createdAt) - t(x.createdAt));

/** The numbers of one repo's row. */
export function repoStats(d: RepoData, now: number, main = "main") {
	const ci = newest(d.runs.filter(r => !isNightly(r) && now - t(r.createdAt) < 30 * DAY)); // a workflow idle for a month says nothing about now
	const week = ci.filter(r => now - t(r.createdAt) < 7 * DAY);
	const done = week.filter(r => r.status === "completed").map(runMs).filter(Number.isFinite);
	const merged = d.prs.filter(p => p.mergedAt && now - t(p.mergedAt) < 7 * DAY);
	const onMain = ci.filter(r => r.headBranch === main && r.status === "completed" && r.event !== "pull_request");
	let redSince: number | undefined;
	if (onMain[0] && red(onMain[0])) { const g = onMain.findIndex(green); const reds = g < 0 ? onMain : onMain.slice(0, g); redSince = t(reds.at(-1)!.createdAt); }
	const nightlyRuns = newest(d.runs.filter(isNightly).filter(r => r.status === "completed"));
	const nightly: Nightly | undefined = d.nightly ?? (nightlyRuns[0] ? { at: t(nightlyRuns[0].createdAt), ok: green(nightlyRuns[0]), ms: runMs(nightlyRuns[0]), failed: [] } : undefined);
	return {
		dots: ci.slice(0, 8).reverse().map(dot).join(""), med: median(done), p90: quantile(done, 0.9), red7: week.filter(red).length,
		state: ci[0] ? (ci[0].status !== "completed" ? "running" : green(ci[0]) ? "green" : red(ci[0]) ? "red" : ci[0].conclusion) : "-",
		prMerge: median(merged.map(p => t(p.mergedAt) - t(p.createdAt))), mergedPerDay: merged.length / 7,
		commitsPerDay: d.commits.filter(c => now - t(c.at) < 7 * DAY).length / 7, nightly, mainRed: onMain[0] ? red(onMain[0]) : false, redSince,
	};
}
const perDay = (x: number) => x ? x.toFixed(1) : "0";
const nightlyCell = (n: Nightly | undefined, now: number) => !n ? "-" : `${n.ok ? "green" : "red"} ${ago(n.at, now)} ${dur(n.ms)}${n.failed.length ? ` (${n.failed.length} failed)` : ""}`;

/** The /health dev table. */
export function devSections(c: DevCache | undefined, now = Date.now(), repos = devRepos()): Section[] {
	if (!c) return [{ title: "Dev", lines: ["No data yet: the health runner fills it within ~10 min (node plugins/health/dev.ts refreshes now)."] }];
	const rows = repos.map(r => {
		const d = c.repos[r.name];
		if (!d) return [r.name, "-", "-", "-", "-", "-", "-", "-", "-", "not fetched"];
		if (d.error && !d.runs.length) return [r.name, "-", "-", "-", "-", "-", "-", "-", "-", `error: ${d.error.slice(0, 40)}`];
		const s = repoStats(d, now);
		return [r.name, s.dots || "-", `${dur(s.med)}/${dur(s.p90)}`, String(s.red7), s.state, dur(s.prMerge), perDay(s.mergedPerDay), perDay(s.commitsPerDay), nightlyCell(s.nightly, now), s.mainRed ? `red since ${ago(s.redSince, now)}` : "green"];
	});
	return [{ title: `Dev (cache ${ago(c.at, now)}; CI and PRs over 7 days)`, table: { head: ["repo", "CI runs", "med/p90", "red 7d", "now", "PR→merge", "merged/d", "commits/d", "nightly", "main"], rows, link: repos.map(r => r.name) } }];
}

/** /health <repo>: the last runs, open and merged PRs, commits per day, the nightly. */
export function repoSections(name: string, c: DevCache | undefined, now = Date.now(), repos = devRepos()): Section[] {
	const r = repos.find(x => x.name.toLowerCase() === name.toLowerCase());
	if (!r) return [{ title: `No repo ${name}`, lines: [`Known: ${repos.map(x => x.name).join(", ")} (config.json knobs.dev.repos)`] }];
	const d = c?.repos[r.name];
	if (!d) return [{ title: `${r.name} (${r.slug})`, lines: ["No data yet."] }];
	const s = repoStats(d, now);
	const days = Array.from({ length: 14 }, (_, i) => d.commits.filter(x => Math.floor((now - t(x.at)) / DAY) === 13 - i).length);
	const open = d.prs.filter(p => p.state === "OPEN"), merged = d.prs.filter(p => p.mergedAt).sort((a, b) => t(b.mergedAt) - t(a.mergedAt)).slice(0, 8);
	return [
		{ title: `${r.name} (${r.slug}), cache ${ago(c!.at, now)}`, red: s.mainRed, lines: [`main ${s.mainRed ? `red since ${ago(s.redSince, now)}` : "green"}; CI median ${dur(s.med)}, p90 ${dur(s.p90)}, ${s.red7} red in 7 days`, `commits/day, 14 days: ${spark(days)} (${days.reduce((a, b) => a + b, 0)})`] },
		{ title: "CI runs", table: { head: ["workflow", "branch", "state", "took", "when"], rows: newest(d.runs).slice(0, 15).map(x => [x.workflowName, x.headBranch.slice(0, 28), x.status === "completed" ? x.conclusion : x.status, dur(runMs(x)), ago(t(x.createdAt), now)]) } },
		{ title: `Open PRs (${open.length})`, table: { head: ["#", "title", "age"], rows: open.map(p => [String(p.number), p.title.slice(0, 50), dur(now - t(p.createdAt))]) } },
		{ title: "Last merged", table: { head: ["#", "title", "to merge", "merged"], rows: merged.map(p => [String(p.number), p.title.slice(0, 50), dur(t(p.mergedAt) - t(p.createdAt)), ago(t(p.mergedAt), now)]) } },
		{ title: "Nightly", red: s.nightly ? !s.nightly.ok : false, lines: s.nightly ? [nightlyCell(s.nightly, now), ...s.nightly.failed.map(f => `  ✗ ${f}`)] : ["no nightly workflow"] },
	];
}

/** One line for the /health summary, worst first. */
export function devSummary(c: DevCache | undefined, now = Date.now(), repos = devRepos()): { red: boolean; text: string } {
	if (!c) return { red: false, text: "dev: no data yet" };
	const bad = repos.flatMap(r => { const d = c.repos[r.name]; if (!d) return []; const s = repoStats(d, now); return [...s.mainRed ? [`${r.name} main red ${ago(s.redSince, now)}`] : [], ...s.nightly && !s.nightly.ok ? [`${r.name} nightly red`] : []]; });
	return { red: bad.length > 0, text: bad.length ? `dev: ${bad.join(", ")}` : `dev: ${repos.length} repos green (cache ${ago(c.at, now)})` };
}

/** phi's nightly: kv `nightly` (ok, at, failures) and its start line in the nightly log for the duration. */
export function phiNightly(n: { ok?: boolean; at?: string; failures?: { file: string; name: string }[] } | undefined, log = ""): Nightly | undefined {
	if (!n || n.ok === undefined || !n.at) return undefined;
	const end = Date.parse(n.at);
	const starts = [...log.matchAll(/^\[nightly (\S+)\] testing /gm)].map(m => Date.parse(m[1]!)).filter(x => x <= end);
	return { at: end, ok: n.ok, ms: starts.length ? end - starts.at(-1)! : undefined, failed: (n.failures ?? []).map(f => `${f.file.replace(/^tests\//, "")} > ${f.name}`) };
}

const gh = (args: string[]) => new Promise<string>((ok, no) => execFile("gh", args, { timeout: 60_000, maxBuffer: 16 << 20 }, quietly((e, out) => e ? no(e) : ok(String(out)))));
async function fetchRepo(r: DevRepo, now: number): Promise<RepoData> {
	const since = new Date(now - 14 * DAY).toISOString();
	const [runs, prs, commits] = await Promise.all([
		gh(["run", "list", "-R", r.slug, "-L", "100", "--json", "databaseId,workflowName,headBranch,status,conclusion,createdAt,updatedAt,startedAt,event"]).then(JSON.parse),
		gh(["pr", "list", "-R", r.slug, "--state", "all", "-L", "60", "--json", "number,title,createdAt,mergedAt,state"]).then(JSON.parse),
		gh(["api", `repos/${r.slug}/commits?sha=main&since=${since}&per_page=100`, "--jq", "[.[] | {at: .commit.committer.date}]"]).then(JSON.parse),
	]);
	return { runs, prs, commits };
}

/** Refresh every repo's raw data into kv (the health runner calls it; a repo that fails keeps its last data). */
export async function refreshDev(now = Date.now(), repos = devRepos(), fetch = fetchRepo): Promise<DevCache> {
	const old = kvGet<DevCache | undefined>(DEV_KEY, undefined);
	const out: DevCache = { at: now, repos: {} };
	for (const r of repos) {
		try { out.repos[r.name] = await fetch(r, now); }
		catch (e) { out.repos[r.name] = { ...(old?.repos[r.name] ?? { runs: [], prs: [], commits: [] }), error: String((e as Error).message ?? e).split("\n")[0] }; }
		if (r.name === "phi") { let log = ""; try { log = readFileSync(join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "logs/nightly.log"), "utf8").slice(-400_000); } catch {} out.repos[r.name]!.nightly = phiNightly(kvGet("nightly", undefined), log); }
	}
	kvSet(DEV_KEY, out);
	return out;
}
export const readDev = () => kvGet<DevCache | undefined>(DEV_KEY, undefined);

// `node plugins/health/dev.ts` refreshes now.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	const c = await refreshDev();
	console.log(Object.entries(c.repos).map(([k, v]) => `${k}: ${v.runs.length} runs, ${v.prs.length} PRs, ${v.commits.length} commits${v.error ? `, error ${v.error}` : ""}`).join("\n"));
}
