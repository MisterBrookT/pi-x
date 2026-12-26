// Phi-only: /health dev's cache lives in phi.db kv and its refresh runs in the health runner (host.ts). Plain Pi has neither.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readKnobs } from "../shared/config.ts";
import { quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";
import type { DevRepo } from "./dev-repos.ts";
import { githubLate, githubNight } from "./github-nightly.ts";
import { nightSources, type Nightly as MacNight } from "./nightly-issues.ts";
import { phiNightly, type Commit, type DevCache, type Nightly, type Pr, type RepoData, type Run } from "./dev.ts";
import { phiHome } from "../shared/phi-home.ts";

const DAY = 86400_000;
const DEV_KEY = "health-dev";
export const devRepos = (): DevRepo[] => readKnobs().dev.repos;

const ghRun = (args: string[]) => new Promise<string>((ok, no) => execFile("gh", args, { timeout: 60_000, maxBuffer: 16 << 20 }, quietly((e, out) => e ? no(e) : ok(String(out)))));
/** The newest `keep` rows and every row of the last 8 days: a busy week is counted whole, a quiet repo keeps its last ones. */
const recent = <T extends { createdAt: string; mergedAt?: string | null }>(rows: T[], keep: number, now: number) =>
	rows.filter((x, i) => i < keep || now - Date.parse(x.mergedAt ?? x.createdAt) < 8 * DAY);
/** One repo from GitHub, on its default branch (not every repo calls it main). */
export async function fetchRepo(r: DevRepo, now: number, gh = ghRun): Promise<RepoData> {
	const since = new Date(now - 14 * DAY).toISOString();
	const [branch, runs, prs, commits] = await Promise.all([
		gh(["api", `repos/${r.slug}`, "--jq", ".default_branch"]).then(s => s.trim()),
		gh(["run", "list", "-R", r.slug, "-L", "800", "--json", "databaseId,workflowName,headBranch,status,conclusion,createdAt,updatedAt,startedAt,event"]).then(JSON.parse),
		gh(["pr", "list", "-R", r.slug, "--state", "all", "-L", "400", "--json", "number,title,createdAt,mergedAt,state"]).then(JSON.parse),
		gh(["api", "--paginate", `repos/${r.slug}/commits?since=${since}&per_page=100`, "--jq", ".[] | {at: .commit.committer.date}"]).then(s => s.split("\n").filter(Boolean).map(l => JSON.parse(l) as Commit)),
	]);
	return { slug: r.slug, branch, runs: recent(runs as Run[], 100, now), prs: recent(prs as Pr[], 60, now), commits };
}

/** The repo's night on GitHub; for phi without one, its Mac night (kv `nightly`, the duration from its log). */
export function nightlyOf(r: DevRepo, github = githubNight, repos = devRepos(), late = githubLate): Nightly | undefined {
	const g = github(r.slug), problem = [g?.problem, late(r.slug)].filter(Boolean).join("; ");
	if (g) return { at: Date.parse(g.at), ok: g.ok && !problem, ...(g.ms === undefined ? {} : { ms: g.ms }), failed: g.breaks.map(f => f.replace(/^tests\//, "")), ...(problem ? { problem } : {}) };
	if (r.name !== "phi") return undefined;
	let log = ""; try { log = readFileSync(join(phiHome(), "logs/nightly.log"), "utf8").slice(-400_000); } catch { /* no log: no duration */ }
	return phiNightly(nightSources(repos, github, kvGet<MacNight | undefined>("nightly", undefined)).find(s => !s.source)?.night, log);
}

/** Refresh every repo's raw data into kv (the health runner calls it; a repo that fails keeps its last data, unless its entry now names another repo). */
export async function refreshDev(now = Date.now(), repos = devRepos(), fetch = fetchRepo): Promise<DevCache> {
	const old = kvGet<DevCache | undefined>(DEV_KEY, undefined);
	const out: DevCache = { at: now, repos: {} };
	for (const r of repos) {
		const last = old?.repos[r.name], same = last && (last.slug ?? r.slug) === r.slug ? last : undefined;
		try { out.repos[r.name] = await fetch(r, now); }
		catch (e) { out.repos[r.name] = { ...(same ?? { slug: r.slug, runs: [], prs: [], commits: [] }), error: String((e as Error).message ?? e).split("\n")[0] }; }
		out.repos[r.name]!.nightly = nightlyOf(r, githubNight, repos);
	}
	kvSet(DEV_KEY, out);
	return out;
}
export const readDev = () => kvGet<DevCache | undefined>(DEV_KEY, undefined);

// `node plugins/health/dev-store.ts` refreshes now.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	void refreshDev().then(c => console.log(Object.entries(c.repos).map(([k, v]) => `${k}: ${v.runs.length} runs, ${v.prs.length} PRs, ${v.commits.length} commits${v.error ? `, error ${v.error}` : ""}`).join("\n"))).catch(error => { console.error(error); process.exitCode = 1; });
}
