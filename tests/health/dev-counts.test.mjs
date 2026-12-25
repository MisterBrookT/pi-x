// @area health @speed commit
// 2026-12-25: Dev showed 14.3 commits a day for three repos (the real numbers were 25 to 28): it read one page of 100 commits, 100 runs
// and 60 PRs, less than a busy week. Rule: a week's numbers count the whole week, and what is stored stays small.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "dev-counts-"));
const { fetchRepo } = await import("../../plugins/health/dev-store.ts"), { repoStats } = await import("../../plugins/health/dev.ts");
const NOW = Date.parse("2026-12-25T12:00:00Z"), HOUR = 3600_000, ago = h => new Date(NOW - h * HOUR).toISOString();
/** One per hour, newest first. */
const hourly = (n, row) => Array.from({ length: n }, (_, i) => row(ago(i + 0.5)));
const runs = hourly(900, at => ({ workflowName: "ci", headBranch: "x", event: "pull_request", status: "completed", conclusion: "failure", createdAt: at, startedAt: at, updatedAt: at }));
const prs = hourly(900, at => ({ number: 1, title: "t", createdAt: at, mergedAt: at, state: "MERGED" })), commits = hourly(300, at => ({ at }));
/** gh as it behaves: a list stops at its limit; an api call gives one page of 100 unless it says --paginate, then --jq runs on each page. */
const gh = async a => {
	const limit = Number(a.find(x => /^\d+$/.test(x)));
	if (a[0] === "run") return JSON.stringify(runs.slice(0, limit));
	if (a[0] === "pr") return JSON.stringify(prs.slice(0, limit));
	if (!/commits/.test(a.join(" "))) return "main\n";
	const rows = a.includes("--paginate") ? commits : commits.slice(0, 100);
	return a.at(-1).startsWith("[") ? JSON.stringify(rows) : rows.map(r => JSON.stringify(r)).join("\n") + "\n";
};

test("a busy week is counted whole: 168 commits, merged PRs and red runs in 7 days", async () => {
	const s = repoStats(await fetchRepo({ name: "x", slug: "o/x" }, NOW, gh), NOW);
	assert.equal(Math.round(s.commitsPerDay * 7), 168);
	assert.equal(Math.round(s.mergedPerDay * 7), 168);
	assert.equal(s.red7, 168);
});

test("older runs and PRs beyond the newest 100 and 60 are not stored", async () => {
	const d = await fetchRepo({ name: "x", slug: "o/x" }, NOW, gh);
	assert.ok(d.runs.length < 200 && d.prs.length < 200, `${d.runs.length} runs, ${d.prs.length} PRs`);
});

test("a quiet repo keeps its last runs and PRs, however old", async () => {
	const old = async a => a[0] === "run" ? JSON.stringify([{ ...runs[0], createdAt: ago(5000) }]) : a[0] === "pr" ? JSON.stringify([{ ...prs[0], createdAt: ago(5000), mergedAt: null, state: "OPEN" }]) : /commits/.test(a.join(" ")) ? "" : "main\n";
	const d = await fetchRepo({ name: "x", slug: "o/x" }, NOW, old);
	assert.deepEqual([d.runs.length, d.prs.length, d.commits.length], [1, 1, 0]);
});
