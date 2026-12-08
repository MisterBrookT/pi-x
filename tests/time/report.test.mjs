// @area health @speed commit
// brook 2026-12-08: "/time: see where agent time goes, so we know which workflow step to speed up". One row per tool
// call (result time - call time, paired by id), model = toolResult -> next assistant under 600 s; incremental by offset.
// A wait (sleep/--watch) is classed by what it polls (gh = ci, /version|release = deploy, ssh/mk status = dgx, test = tests)
// and is avoidable on overshoot (same output as the previous same-kind wait) or idle (nothing else running and the next
// call does not use the result). /time shows category x column hours, % of the latest column, bars, top 5 avoidable.
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "time-"));
process.env.PHI_HISTORY_DB = join(root, "history.db");
const sessions = join(root, "sessions");
mkdirSync(join(sessions, "repo"), { recursive: true });
const store = await jiti.import("../../plugins/time/store.ts");
const { category, waitKind, avoidable } = await jiti.import("../../plugins/time/classify.ts");
const { render, parseArgs } = await jiti.import("../../plugins/time/report.ts");

const T0 = new Date(2026, 11, 7, 10, 0, 0).getTime();
const at = (s) => new Date(T0 + s * 1000).toISOString();
const call = (s, id, command, name = "bash") => JSON.stringify({ type: "message", timestamp: at(s), message: { role: "assistant", content: [{ type: "toolCall", id, name, arguments: { command } }] } }) + "\n";
const result = (s, id, text = "ok") => JSON.stringify({ type: "message", timestamp: at(s), message: { role: "toolResult", toolCallId: id, content: [{ type: "text", text }] } }) + "\n";
const head = (id, cwd) => JSON.stringify({ type: "session", id, timestamp: at(0), cwd }) + "\n";

test("waits are classed by what the command polls; other tools by name", () => {
	assert.equal(waitKind("sleep 60; gh pr checks 12"), "ci");
	assert.equal(waitKind("sleep 30 && curl -s https://x/version"), "deploy");
	assert.equal(waitKind("sleep 600; ssh dgx mk status"), "dgx");
	assert.equal(waitKind("sleep 20; node --test tests/a.test.mjs"), "tests");
	assert.equal(waitKind("sleep 5"), "other");
	assert.deepEqual(category("bash", "gh pr checks 3 --watch"), { cat: "wait:ci", kind: "ci" });
	assert.equal(category("bash", "git commit -m x").cat, "commit hook");
	assert.equal(category("bash", "npm run check").cat, "local tests");
	assert.equal(category("bash", "ssh dgx ls").cat, "DGX ssh");
	assert.equal(category("bash", "gh pr view 3").cat, "PR/CI cmds");
	assert.equal(category("bash", "rg foo").cat, "bash");
	assert.equal(category("edit", "").cat, "files");
	assert.equal(category("subagent", "").cat, "agents/user");
});

test("avoidable: overshoot (same output twice) and idle (unrelated next action); busy or related = needed", () => {
	const r = (at, cmd, sec, out = "", tool = "bash") => ({ session: "s", at: T0 + at * 1000, tool, ...category(tool, cmd), cmd, sec, out });
	// idle: CI wait, nothing running, next call is an unrelated grep.
	assert.deepEqual(avoidable([r(0, "sleep 300; gh pr checks 1", 300, "pending"), r(301, "rg foo", 1)]), ["idle", ""]);
	// related next action: needed.
	assert.deepEqual(avoidable([r(0, "sleep 300; gh pr checks 1", 300, "pending"), r(301, "gh pr merge 1", 1)]), ["", ""]);
	// overshoot: second poll returned the same (digits ignored by the indexer's fingerprint, here equal strings).
	assert.deepEqual(avoidable([r(0, "sleep 60; gh pr checks 1", 60, "pending"), r(61, "sleep 60; gh pr checks 1", 60, "pending"), r(122, "gh pr merge 1", 1)]), ["", "overshoot", ""]);
	// busy: a subagent started 5 min before = something else was running.
	assert.deepEqual(avoidable([r(-300, "", 2, "", "subagent"), r(0, "sleep 300; gh pr checks 1", 300, "x"), r(301, "rg foo", 1)]), ["", "", ""]);
	// no next action (turn ended): needed.
	assert.deepEqual(avoidable([r(0, "sleep 300; gh pr checks 1", 300, "x")]), [""]);
});

test("index pairs call and result by id, adds model gaps < 600 s, and a rerun reads only new lines", () => {
	const f = join(sessions, "repo", "a.jsonl");
	writeFileSync(f, head("sa", "/Users/b/workspace/tools/phi") + call(0, "c1", "sleep 300; gh pr checks 1") + result(300, "c1", "pending 3") + call(310, "c2", "rg foo"));
	assert.equal(store.indexFile(f), 2, "wait c1 + model gap 300->310; c2 still pending");
	assert.equal(store.indexFile(f), 0, "nothing new");
	appendFileSync(f, result(312, "c2") + call(2000, "c3", "ls") + result(2001, "c3"));
	assert.equal(store.indexFile(f), 2, "c2 pairs across reads; 312->2000 gap is over 600 s, not model");
	const rows = store.rowsSince(T0 - 1);
	assert.deepEqual(rows.map((r) => [r.tool, r.cat, r.sec]), [["bash", "wait:ci", 300], ["model", "model", 10], ["bash", "bash", 2], ["bash", "bash", 1]]);
	assert.equal(store.rowsSince(T0 - 1, "kestrel").length, 0, "repo filter");
	const lines = render(rows, parseArgs("day"), T0 + 3600_000);
	const text = lines.join("\n");
	assert.match(text, /^avoidable\s+0\.1/m, "the idle CI wait (next call rg) counts as avoidable");
	assert.match(text, /Top avoidable waits[\s\S]*1\s+0\.1h\s+ci: gh pr checks N/);
	assert.ok(lines.every((l) => l.length <= 46), "fits a phone");
});

test("month view: 4 week columns, the % of the latest week, a bar per week", () => {
	const rows = [{ session: "s", at: T0, tool: "model", cat: "model", kind: "", cmd: "", sec: 7200, out: "" }, { session: "s", at: T0 - 8 * 86400_000, tool: "edit", cat: "files", kind: "", cmd: "", sec: 3600, out: "" }];
	const lines = render(rows, parseArgs(""), T0);
	assert.match(lines[2], /%$/);
	assert.match(lines.find((l) => l.startsWith("model")), /2\.0\s+100%$/);
	assert.equal(lines.filter((l) => /^\d\d-\d\d /.test(l)).length, 4);
	assert.deepEqual(parseArgs("week kestrel"), { span: "week", repo: "kestrel" });
});
