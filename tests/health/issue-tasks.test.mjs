// @area health @speed commit
// tools 2026-12-25: open issues reach the session that owns them. Rule: only `ready` ones, never paid work, one at a time per owner,
// and an issue is sent once.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "issue-tasks-"));
const { dryRun, handOutIssues, issueText, planTasks, readIssue, readRepo } = await import("../../plugins/health/issue-tasks.ts");

const O = { lead: "main", repos: { app: "app-dev", lib: "lib-dev" }, checks: { disk: "ops" }, skip: ["question"], atOnce: 1, asks: { "app-dev": "area", "lib-dev": null } };
const issue = (number, ...labels) => ({ number, title: `t${number}`, labels, createdAt: `2026-12-${String(number).padStart(2, "0")}` });
const repo = (name, ...issues) => ({ name, slug: `o/${name}`, public: false, issues });
const to = p => p.send.map(t => `${t.key}>${t.to}`);

test("only ready issues go out; costs, skip labels, nightly files and unlisted repos never do", () => {
	const nightly = { ...issue(5, "ready"), title: "tests/a/b.test.mjs" };
	const p = planTasks([repo("app", issue(1), issue(2, "ready", "costs"), issue(3, "ready", "question"), issue(4, "ready"), nightly), repo("other", issue(6, "ready"))], O, {});
	assert.deepEqual(to(p), ["o/app#4>app-dev"]); assert.deepEqual(p.counts, { ready: 1, lead: 1, brook: 2 });
});

test("an owner label wins; an unknown name or two names go to the lead", () => {
	const all = { ...O, atOnce: 9 }, p = planTasks([repo("app", issue(1, "ready", "owner:ops"), issue(2, "ready", "owner:nobody"), issue(3, "ready", "owner:ops", "owner:lib-dev"))], all, {});
	assert.deepEqual(to(p), ["o/app#1>ops", "o/app#2>main", "o/app#3>main"]);
});

test("one at a time, oldest first; closing it or taking `ready` off frees the owner", () => {
	const two = [repo("app", issue(9, "ready"), issue(4, "ready"))], p = planTasks(two, O, {});
	assert.deepEqual(to(p), ["o/app#4>app-dev"]); assert.deepEqual(p.wait.map(t => [t.key, t.behind]), [["o/app#9", ["o/app#4"]]]);
	const given = { "o/app#4": { to: "app-dev", at: 1 } };
	assert.deepEqual(to(planTasks(two, O, given)), []);
	assert.deepEqual(to(planTasks([repo("app", issue(9, "ready"))], O, given)), ["o/app#9>app-dev"]);
	assert.deepEqual(to(planTasks([repo("app", issue(9, "ready"), issue(4))], O, given)), ["o/app#9>app-dev"]);
});

test("a repo that cannot be read keeps what was given", async () => {
	const down = await readRepo({ name: "app", slug: "o/app" }, async () => { throw new Error("offline\nmore"); }); assert.equal(down.error, "offline");
	const given = { "o/app#4": { to: "app-dev", at: 1 } }; assert.deepEqual(planTasks([down], O, given).given, given);
});

test("sent once; an owner that cannot be started leaves it to the lead; neither reachable: tried again", async () => {
	let state = {}, sent = [], bad = [];
	const io = { owners: () => O, read: async () => [repo("app", issue(1, "ready")), repo("lib", issue(2, "ready"))], again: async () => issue(1, "ready"), load: () => state, save: g => { state = structuredClone(g); }, now: () => 7,
		deliver: async r => { if (bad.includes(r.to)) throw new Error("no folder"); sent.push(r); } };
	bad = ["lib-dev", "main"]; await handOutIssues(io); assert.deepEqual(sent.map(r => r.to), ["app-dev"]); assert.deepEqual(Object.keys(state), ["o/app#1"]);
	bad = ["lib-dev"]; await handOutIssues(io); assert.equal(sent.length, 2); assert.equal(sent[1].to, "main"); assert.match(sent[1].text, /^lib-dev could not be started \(no folder\)/);
	await handOutIssues(io); assert.equal(sent.length, 2);
});

test("the message says to read the comments, and whose count in a public repo; a dry run sends and saves nothing", async () => {
	const t = { key: "o/app#1", repo: "app", slug: "o/app", number: 1, title: "x", to: "app-dev", public: false };
	assert.match(issueText(t, O), /Read the issue and its comments/); assert.doesNotMatch(issueText(t, O), /collaborator/); assert.match(issueText({ ...t, public: true }, O), /only comments by its owner or a collaborator/);
	assert.match(issueText(t, O), /in the PR or commit\..*send area one message/); assert.match(issueText({ ...t, to: "lib-dev" }, O), /decide yourself/); assert.match(issueText({ ...t, to: "ops" }, O), /send main one message/);
	const never = () => assert.fail("a dry run"), text = await dryRun({ owners: () => O, read: async () => [repo("app", issue(1, "ready"))], load: () => ({}), save: never, deliver: never });
	assert.match(text, /- to app-dev: app issue #1/);
});

test("pull requests are not issues", async () => {
	const raw = [[{ number: 1, title: "a", created_at: "x", labels: [{ name: "ready" }] }, { number: 2, title: "pr", created_at: "x", labels: [], pull_request: {} }]];
	const r = await readRepo({ name: "app", slug: "o/app" }, async a => a.includes("--jq") ? "false\n" : JSON.stringify(raw));
	assert.deepEqual([r.public, r.issues.map(i => i.number)], [true, [1]]);
});

test("read again right before sending: closed, not ready, paid, assigned, moved or unreadable is not sent", async () => {
	const never = async () => assert.fail("sent"), run = again => handOutIssues({ owners: () => O, read: async () => [repo("app", issue(1, "ready"))], again, load: () => ({}), save: g => assert.deepEqual(g, {}), deliver: never });
	for (const now of [undefined, issue(1), issue(1, "ready", "costs"), { ...issue(1, "ready"), assigned: true }, issue(1, "ready", "owner:ops")]) await run(async () => now);
	await run(async () => { throw new Error("offline"); });
	const raw = { number: 1, title: "a", created_at: "x", labels: [{ name: "ready" }], assignees: [{ login: "p" }] }, t = { slug: "o/app", number: 1 };
	assert.equal(await readIssue(t, async () => JSON.stringify({ ...raw, state: "closed" })), undefined);
	assert.equal((await readIssue(t, async () => JSON.stringify({ ...raw, state: "open" }))).assigned, true);
});

test("the counts of the last run are one line in /health", async () => {
	const { kvGet, kvSet } = await import("../../plugins/shared/phidb.ts"), { issuesLine } = await import("../../plugins/health/issue-tasks.ts"), { view } = await import("../../plugins/health/home.ts");
	assert.equal(issuesLine(), undefined); let got;
	await handOutIssues({ owners: () => O, read: async () => [repo("app", issue(1), issue(2, "ready", "costs"))], load: () => ({}), save() {}, count: c => { got = c; } });
	kvSet("health-issue-counts", got); assert.ok(kvGet("health-issue-counts"));
	const src = { dev: () => undefined, mac: () => { throw new Error("no"); }, sessions: () => [], cores: 1, repos: () => [], issues: () => issuesLine() };
	assert.match(view("", src)[0].lines.join("\n"), /- issues: 0 ready, 1 waiting for a lead, 1 blocked by a label/);
});
