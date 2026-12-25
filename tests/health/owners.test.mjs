// @area health @speed commit
// brook 2026-12-25 (via tools): issue owners come from the user's own list, never from names in this public repo. Rule: without a
// readable list nothing is sent to a guessed session, and /health says so in red.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "owners-"));
mkdirSync(join(home, "config"));
const { checkOwner, ownersProblem, readOwners, repoOwner } = await import("../../plugins/health/owners.ts");
const put = v => writeFileSync(join(home, "config/owners.json"), typeof v === "string" ? v : JSON.stringify(v));
const LIST = { lead: "main", repos: { app: "app-dev" }, checks: { disk: "ops" } };

test("no list: alerts, builds and tasks reach nobody, and the summary is red", async () => {
	const { applyResults } = await import("../../plugins/health/runner.ts"), { makeNotify } = await import("../../plugins/health/builds.ts"), { assignTask } = await import("../../plugins/health/nightly-issues.ts");
	const never = async () => assert.fail("sent"), h = { repo: "phi", file: "f", title: "f", kind: "break", issue: 1, day: "d" };
	assert.deepEqual(await applyResults([{ id: "disk", fail: "full" }], never), { sent: [] });
	await assert.rejects(makeNotify(never, async () => ({}))({ repo: "o/app", kind: "red", text: "x" }), /owners\.json is missing/, "kept unsent, tried again");
	await assert.rejects(assignTask(h, { issues: "o/r", deliver: never, prSession: async () => undefined }), /owners\.json is missing/);
	const { view } = await import("../../plugins/health/home.ts"), src = { dev: () => undefined, mac: () => { throw new Error("no"); }, sessions: () => [], cores: 1, repos: () => [] };
	assert.match(view("", { ...src, owners: () => ownersProblem() })[0].lines.join("\n"), /✗ health alerts and nightly tasks go to nobody: owners\.json is missing/);
	put(LIST);
	assert.doesNotMatch(view("", { ...src, owners: () => ownersProblem() })[0].lines.join("\n"), /owners/);
});

test("a repo's or a check's owner, else the lead; only a check set to null has none", () => {
	put(LIST); const o = readOwners();
	assert.deepEqual([repoOwner(o, "app"), repoOwner(o, "other"), repoOwner(o, undefined), repoOwner(o, "constructor")], ["app-dev", "main", "main", "main"]);
	assert.deepEqual([checkOwner(o, "disk"), checkOwner(o, "made-up"), checkOwner(o, "constructor")], ["ops", "main", "main"]);
	put({ ...LIST, checks: { disk: null } }); assert.equal(checkOwner(readOwners(), "disk"), undefined);
	put(LIST);
	assert.deepEqual([o.skip, o.atOnce], [[], 1]);
});

test("a broken list says what is wrong", () => {
	for (const [v, why] of [["{", /cannot be read/], [[], /must be an object/], [{ repos: {} }, /lead must be/], [{ ...LIST, repos: { app: 1 } }, /repos\.app must be/], [{ ...LIST, skip: "x" }, /skip must be/], [{ ...LIST, atOnce: 0 }, /atOnce must be/], [{ ...LIST, send: "no" }, /send must be/], [{ ...LIST, asks: { app: 1 } }, /asks\.app must be/]]) {
		put(v); assert.match(ownersProblem() ?? "", why, JSON.stringify(v));
	}
});

test("the health code names no session of its own", () => {
	const dir = new URL("../../plugins/health/", import.meta.url);
	for (const f of readdirSync(dir).filter(f => f.endsWith(".ts"))) assert.doesNotMatch(readFileSync(new URL(f, dir), "utf8"), /"(tools|phi-personal|hub)"/, f);
});

test("the off switch stops alerts, nightly tasks and issues, and /health says so", async () => {
	put({ ...LIST, send: false }); const never = async () => assert.fail("sent");
	const { applyResults } = await import("../../plugins/health/runner.ts"), { assignTask } = await import("../../plugins/health/nightly-issues.ts"), { handOutIssues } = await import("../../plugins/health/issue-tasks.ts");
	assert.deepEqual(await applyResults([{ id: "disk", fail: "full" }], never), { sent: [] });
	await assert.rejects(assignTask({ repo: "phi", file: "f", title: "f", kind: "break", issue: 1, day: "d" }, { issues: "o/r", deliver: never, prSession: async () => undefined }), /switched off/);
	await assert.rejects(handOutIssues({ read: never, deliver: never }), /switched off/);
	assert.match(ownersProblem(), /go to nobody: switched off in owners\.json/);
	put({ ...LIST, send: true }); assert.equal(ownersProblem(), undefined);
});

// tools 2026-12-26: "sources", "4u-model" and "config" had no row, so from 12-16 on their alerts reached nobody, and nothing said so.
test("a failing check nobody listed is told to the lead; one set to null is not told", async () => {
	const { applyResults } = await import("../../plugins/health/runner.ts"), to = [];
	put({ ...LIST, checks: { quiet: null } });
	const r = await applyResults([{ id: "made-up", fail: "broken" }, { id: "quiet", fail: "broken" }], async a => { to.push([a.to, a.key]); });
	assert.deepEqual(to, [["main", "made-up"]]); assert.deepEqual(r.sent, ["made-up"]);
});
