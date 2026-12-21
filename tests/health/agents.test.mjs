// @area health @speed commit
// brook 2026-12-14: /pulse replaces /time, and adds one line per session (below). brook 2026-12-08: "/time: see where agent time goes, so we know which workflow step to speed up". One row per tool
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
const store = await jiti.import("../../plugins/health/time-store.ts");
const { category, waitKind, avoidable } = await jiti.import("../../plugins/health/time-classify.ts");
const { render, parseArgs, sessionLines } = await jiti.import("../../plugins/health/time-report.ts");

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
	assert.ok(lines.slice(0, lines.indexOf("") > 0 ? lines.findIndex((l) => l.startsWith("Sessions")) : lines.length).every((l) => l.length <= 46), "the table fits a phone");
});

test("month view: 4 week columns, the % of the latest week, a bar per week", () => {
	const rows = [{ session: "s", at: T0, tool: "model", cat: "model", kind: "", cmd: "", sec: 7200, out: "" }, { session: "s", at: T0 - 8 * 86400_000, tool: "edit", cat: "files", kind: "", cmd: "", sec: 3600, out: "" }];
	const lines = render(rows, parseArgs(""), T0);
	assert.match(lines[2], /%$/);
	assert.match(lines.find((l) => l.startsWith("model")), /2\.0\s+100%$/);
	assert.equal(lines.filter((l) => /^\d\d-\d\d /.test(l)).length, 4);
	assert.deepEqual(parseArgs("week kestrel"), { span: "week", repo: "kestrel" });
});

// brook 2026-12-14: "/pulse: one line per session (last day by default): wall, agent % (model + files + edits), wait %
// (all wait:* + PR/CI cmds polling), run % (bash/tests/hooks), verdict: ok when agent >= 60%, else the top 3 wait
// sources." Rule 12-14: more than 60% of time in the agent's own work (thinking, writing) is healthy; most time on CI or
// waiting is bad. Fixture: one session file per case, indexed for real, names from session_info.
test("per session: agent/wait/run %, ok at agent >= 60%, else the top 3 wait sources; named from session_info", () => {
	const dir = join(sessions, "pulse"); mkdirSync(dir, { recursive: true });
	const info = (name) => JSON.stringify({ type: "session_info", timestamp: at(1), name }) + "\n";
	// healthy: 20 min of model (4 gaps of 300 s), one 60 s edit, one 60 s bash.
	let a = head("good", "/w/tools/phi") + info("phi-good");
	let t = 10;
	for (let i = 0; i < 4; i++) { a += call(t, `e${i}`, "", "edit") + result(t + 15, `e${i}`); t += 15 + 300; }
	a += call(t, "b1", "rg x") + result(t + 60, "b1");
	writeFileSync(join(dir, "good.jsonl"), a);
	// waiting: 5 min model, then CI waits (2 x 600 s gh), a 300 s release wait, a 120 s sleep, a 60 s pr view.
	let b = head("bad", "/w/tools/phi-personal") + info("pp-worker");
	b += call(10, "x0", "ls") + result(11, "x0");
	b += call(311, "w1", "sleep 600; gh pr checks 3") + result(911, "w1", "pending") + call(912, "w2", "sleep 600; gh pr checks 3") + result(1512, "w2", "pending");
	b += call(1513, "w3", "sleep 300; curl -s localhost/version") + result(1813, "w3", "v1");
	b += call(1814, "w4", "sleep 120") + result(1934, "w4") + call(1935, "p1", "gh pr view 3") + result(1995, "p1");
	writeFileSync(join(dir, "bad.jsonl"), b);
	// tiny: 2 min of work, left out.
	writeFileSync(join(dir, "tiny.jsonl"), head("tiny", "/w/x") + call(10, "y", "ls") + result(130, "y"));
	store.indexAll(dir, 0);
	const rows = store.rowsSince(T0 - 1).filter((r) => r.file.includes("/pulse/"));
	const lines = sessionLines(rows, parseArgs(""), T0 + 3 * 3600_000);
	assert.match(lines[0], /^Sessions, last 24 h \(ok = agent >= 60%\)/);
	assert.match(lines[1], /session\s+wall\s+agent\s+wait\s+run\s+verdict/);
	assert.equal(lines.length, 4, "header, columns, two sessions (tiny under 5 min left out)");
	const bad = lines.find((l) => l.startsWith("pp-worker")), good = lines.find((l) => l.startsWith("phi-good"));
	// good: model 1200 + edits 60 = 1260 of 1320 -> 95% agent; bash 60 -> 5% run.
	assert.match(good, /^phi-good\s+0\.4h\s+95%\s+0%\s+5%\s+ok$/);
	// bad: model 300 (11 -> 311), waits 1200 + 300 + 120 + pr view 60 = 1680, ls 1 -> agent 15%, wait 85%.
	assert.match(bad, /^pp-worker\s+0\.6h\s+15%\s+85%\s+0%\s+/);
	const verdict = bad.split(/0%\s+/).at(-1);
	assert.deepEqual(verdict.split("; "), ["0.3h ci: gh pr checks N", "0.1h deploy: curl -s localhost/ve", "0.0h other: sleep"], "top 3 wait sources (hours, kind: command), biggest first");
	// the full /pulse output ends with the session lines.
	assert.deepEqual(render(rows, parseArgs(""), T0 + 3 * 3600_000).slice(-4), lines);
});

// brook 2026-12-19: "/health becomes one home with subviews, replacing /pulse ... delete plugins/pulse and the /pulse
// command ... /pulse is gone, and /health agents shows what pulse showed."
test("/pulse is gone; /health agents shows the pulse view; /health agents usage the slash usage list", async () => {
	const { existsSync, readFileSync } = await import("node:fs");
	assert.equal(existsSync(new URL("../../plugins/pulse", import.meta.url)), false);
	assert.doesNotMatch(readFileSync(new URL("../../package.json", import.meta.url), "utf8"), /pulse/);
	const commands = new Map(), sent = [];
	const { default: health } = await jiti.import("../../plugins/health/index.ts");
	health({ registerCommand: (n, c) => commands.set(n, c), on: () => {}, sendMessage: m => sent.push(m), registerMessageRenderer: () => {} }, { now: () => new Date(T0), config: () => ({ evening: ["18:00", "07:00"] }), log: () => {}, warned: { last: () => "", mark() {} } });
	assert.deepEqual([...commands.keys()].sort(), ["health", "health-runner", "prompt-recap"]);
	const { view } = await jiti.import("../../plugins/health/home.ts");
	const src = { dev: () => undefined, mac: () => { throw new Error("no mac"); }, agents: (a, now) => render(store.rowsSince(T0 - 1), parseArgs(a), now), sessions: () => [], cores: 8 };
	const [agents] = view("agents", src, T0 + 3 * 3600_000);
	assert.deepEqual(agents.lines, render(store.rowsSince(T0 - 1), parseArgs(""), T0 + 3 * 3600_000), "the same text /pulse printed");
	await commands.get("health").handler("agents usage");
	assert.equal(sent.at(-1).customType, "phi-health"); assert.equal(sent.at(-1).display, true);
});
