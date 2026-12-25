// @area health @speed commit
// 2026-12-25: finbench's entry was changed to a repo whose default branch is not called main: its commits could not be read, and main
// red could not show. Rule: a repo is read on its own default branch, and an entry that now names another repo drops the old repo's numbers.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "default-branch-"));
const { fetchRepo, refreshDev } = await import("../../plugins/health/dev-store.ts"), { repoStats } = await import("../../plugins/health/dev.ts");
const NOW = Date.parse("2026-12-25T12:00:00Z"), at = new Date(NOW - 3600_000).toISOString();
const run = { workflowName: "ci", headBranch: "paper-v2", event: "push", status: "completed", conclusion: "failure", createdAt: at, startedAt: at, updatedAt: at };
const gh = async a => a[0] === "run" ? JSON.stringify([run]) : a[0] === "pr" ? "[]" : a[1] === "repos/o/new" ? "paper-v2\n" : /sha=main/.test(a.join(" ")) ? Promise.reject(new Error("HTTP 404")) : JSON.stringify({ at }) + "\n";

test("commits and main red come from the repo's own default branch", async () => {
	const d = await fetchRepo({ name: "x", slug: "o/new" }, NOW, gh), s = repoStats(d, NOW);
	assert.equal(d.commits.length, 1); assert.equal(s.mainRed, true); assert.equal(s.redSince, Date.parse(at));
});

test("a failed read keeps the last numbers of the same repo, never those of the repo the entry named before", async () => {
	const fail = async () => { throw new Error("HTTP 502"); }, commits = async slug => (await refreshDev(NOW, [{ name: "x", slug }], fail)).repos.x.commits.length;
	await refreshDev(NOW, [{ name: "x", slug: "o/new" }], (r, now) => fetchRepo(r, now, gh));
	assert.equal(await commits("o/new"), 1); assert.equal(await commits("o/other"), 0);
});
