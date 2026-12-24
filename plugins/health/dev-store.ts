// Phi-only: /health dev's cache lives in phi.db kv and its refresh runs in the health runner (host.ts). Plain Pi has neither.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readConfig } from "../core/config.ts";
import { quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";
import { DEV_REPOS, type DevRepo } from "./dev-repos.ts";
import { phiNightly, type DevCache, type RepoData } from "./dev.ts";

const DAY = 86400_000;
const DEV_KEY = "health-dev";
export const devRepos = (): DevRepo[] => { try { return (readConfig().knobs as unknown as { dev?: { repos: DevRepo[] } }).dev?.repos ?? DEV_REPOS; } catch { return DEV_REPOS; } };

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

// `node plugins/health/dev-store.ts` refreshes now.
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) {
	void refreshDev().then(c => console.log(Object.entries(c.repos).map(([k, v]) => `${k}: ${v.runs.length} runs, ${v.prs.length} PRs, ${v.commits.length} commits${v.error ? `, error ${v.error}` : ""}`).join("\n"))).catch(error => { console.error(error); process.exitCode = 1; });
}
