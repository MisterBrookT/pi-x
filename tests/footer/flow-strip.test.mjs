// @area ui-mac @speed commit
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 2026-11-22: "/footer -> /strip (the whole area around the input box). One registry: every piece around the input
// registers into it, each with a knob. Groups by meaning: Work (todo: off/now/3/all, default now = ONE line
// `todo 3/9 now: <item>`; subagents: off/one line/each, default one line `2 workers  <task>, <task>  9m`), Attention
// (4u: off/when new/always), Session (folder, model, thinking, the metrics). A preset row: lean / full.
// The status row ('2 agents running') is removed; its waits/jobs go into the same work line.
// Live preview at the top of /strip that re-renders on every change. Remove ai slop like dot: no · • ▸ ● ⎿, no '…'."
// brook 2026-11-22 (screenshot): "the subagent line is cut with '…' and the model name never shows": a max width knob
// (40/60/80/full) for subagents, todo now and 4u; cuts drop the task text first at a word boundary, never the model or time.
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-strip-"));
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const R = await jiti.import("../../plugins/shared/strip-registry.ts");
const { workLine, wordCut } = await jiti.import("../../plugins/shared/strip-render.ts");
const { stripPage, stripPreview, STRIP_HINT } = await jiti.import("../../plugins/footer/strip-page.ts");
const { todoStripLines } = await jiti.import("../../plugins/todo/todo-list.ts");
(await jiti.import("../../plugins/subagents/host.ts")).host(); // the Phi host registers the subagents /strip preview
const { kvGet, kvSet, kvDel } = await jiti.import("../../plugins/shared/phidb.ts");
// The Phi app lends its database to the strip registry through the services query; plain Pi keeps the strip in memory.
R.bindStripHost({ events: { emit: (n, d) => { if (n === "phi:services:query") Object.assign(d, { kvGet, kvSet, kvDel }); } } });

const plain = { fg: (_c, s) => s, bold: s => s };
const SLOP = /[·•▸●⎿…]/;
const fresh = () => { R.resetStripCache(); R.applyStripPreset("lean"); };

test("registry: old kv 'footer' folds into kv 'strip' once and the old key is dropped", () => {
	kvSet("footer", { cost: true, provider: false, bogus: true });
	R.resetStripCache();
	assert.equal(R.stripValue("cost"), "on");
	assert.equal(R.stripValue("provider"), "off");
	assert.equal(R.stripValue("todo"), "now", "unnamed pieces take the lean default");
	assert.equal(kvGet("footer", null), null, "old key gone");
	assert.deepEqual(kvGet("strip"), { cost: true, provider: false }, "brook 12-06: on/off stored as booleans");
	R.setStripValue("todo.width", "60");
	assert.equal(kvGet("strip")["todo.width"], 60, "brook 12-06: widths stored as numbers");
	kvSet("strip", { cost: "on", "todo.width": "40" }); R.resetStripCache();
	assert.equal(R.stripValue("todo.width"), "40"); assert.deepEqual(kvGet("strip"), { cost: true, "todo.width": 40 }, "old string values are rewritten once");
	R.setStripValue("todo", "all");
	R.resetStripCache();
	assert.equal(R.stripValue("todo"), "all", "a change persists");
	R.setStripValue("todo", "nonsense");
	assert.equal(R.stripValue("todo"), "all", "unknown values are refused");
	// brook 11-24: pins were removed (todo kept, 11-25).
	assert.ok(!R.STRIP_PIECES.some(p => p.id === "pins"));
	for (const g of ["work", "session"]) assert.ok(R.STRIP_PIECES.some(p => p.group === g), g); // attention: plugins register theirs
	R.applyStripPreset("full"); assert.equal(R.stripPreset(), "full"); assert.equal(R.stripValue("subagents"), "each");
	R.applyStripPreset("lean"); assert.equal(R.stripPreset(), "lean");
});

const todo = { done: 3, total: 9, now: "Wire the registry", items: [{ id: "3", text: "a", status: "done" }, { id: "4", text: "Wire the registry", status: "active" }, { id: "5", text: "b", status: "pending" }, { id: "6", text: "c", status: "pending" }, { id: "7", text: "d", status: "pending" }] };
test("todo knob: now is one line, 3 caps the open rows, all shows the list", () => {
	assert.deepEqual(todoStripLines(todo, "now", 80), ["todo 3/9 now: Wire the registry"]);
	assert.equal(todoStripLines(todo, "3", 80).length, 4, "rule + 3 open rows");
	assert.equal(todoStripLines(todo, "all", 80).length, 6);
	assert.deepEqual(todoStripLines(todo, "off", 80), []);
	assert.ok(todoStripLines({ ...todo, now: "one two three four five six seven" }, "now", 30)[0].length <= 30, "the width knob caps the now line");
});

const now = 1_000_000_000;
const workers = [
	{ agent: "worker", task: "Tonight's main goal", model: "opus 5.5", startedAt: now - 9 * 60_000, running: true },
	{ agent: "scout", task: "mlkit", model: "gpt-6.1-sol", startedAt: now - 60_000, running: true },
];
test("one work line merges N workers with their model names, and carries the jobs (no status row)", () => {
	assert.equal(workLine(workers, undefined, 200, now, false), "2 workers  opus-5-5 Tonight's main goal, sol mlkit  9m");
	assert.equal(workLine(workers, "1 background job running", 200, now, false), "2 workers, 1 background job running  opus-5-5 Tonight's main goal, sol mlkit  9m");
	assert.equal(workLine([], "1 background job running", 200, now, false), "1 background job running");
	assert.equal(workLine(workers, "1 background job + 2 agents running", 200, now, false).split("  ")[0], "2 workers, 1 background job running", "workers are counted once");
	assert.equal(workLine(workers, "2 agents running, check 18:00", 200, now, false).split("  ")[0], "2 workers, check 18:00");
	assert.equal(workLine([], undefined, 200, now), undefined);
});

test("width knob: the line gets shorter; at the narrowest width the task goes first, the models and time stay, no '…'", () => {
	const long = [{ ...workers[0], task: "Tonight's main goal is the strip redesign with live preview" }, workers[1]];
	const wide = workLine(long, undefined, 200, now, false), narrow = workLine(long, undefined, 40, now, false);
	assert.ok(narrow.length < wide.length && narrow.length <= 40, narrow);
	assert.match(narrow, /opus-5-5/); assert.match(narrow, /sol/); assert.match(narrow, /9m$/);
	assert.doesNotMatch(narrow, SLOP);
	assert.equal(wordCut("alpha beta gamma", 12), "alpha beta", "cut at a word, nothing added");
});

test("toggling subagents changes the real work line render in the footer plugin's widget path", async () => {
	fresh();
	const { default: footer } = await jiti.import("../../plugins/footer/index.ts");
	const { setPart } = await jiti.import("../../plugins/shared/screen-parts.ts");
	const setSubagents = rows => setPart({ events: { emit() {} } }, "subagents", rows);
	setSubagents([{ agent: "worker", task: "fix things", model: "opus 5.5", startedAt: Date.now() - 60_000, running: true, line: "", glyph: "" }]);
	const handlers = new Map(), statuses = new Map();
	const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, f), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {} };
	withPhiHost(pi); footer(pi);
	let widget;
	const ctx = { hasUI: true, cwd: "/tmp", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getEntries: () => [], getLeafId: () => null }, ui: { setFooter: f => f({ requestRender() {} }, plain, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => null }), setWidget: (k, f) => { if (k === "phi-status") widget = f; }, setStatus() {}, setWorkingMessage() {} } };
	await handlers.get("session_start")({}, ctx);
	const row = widget({ requestRender() {} }, plain);
	const on = row.render(120).join("\n");
	// brook 12-03: the Mac row is the phone strip (shared/strip-line.ts): the helper count, not the per-worker detail.
	assert.match(on, /1 helper/);
	assert.doesNotMatch(on, /agents? running/, "the old status row text is gone");
	row.dispose?.(); setSubagents(undefined); fresh();
});

test("the /strip page preview changes after a toggle; no slop glyphs on the page or the strip", () => {
	fresh();
	let paints = 0;
	const page = stripPage(plain, () => {}, () => paints++);
	const before = page.render(100).join("\n");
	assert.match(before, /^Strip/);
	assert.match(before, /todo 3\/9 now:/);
	assert.match(before, /2 workers, 1 background job running  opus-5-5 .*sol/);
	assert.ok(before.includes(STRIP_HINT));
	assert.doesNotMatch(before, SLOP);
	page.handleInput("\x1b[B");  // down to Todo
	page.handleInput("\r");       // todo now -> 3
	const after = page.render(100).join("\n");
	assert.notEqual(after, before);
	assert.doesNotMatch(after, /todo 3\/9 now:/);
	assert.ok(paints >= 2, "each change asks for a repaint");
	R.applyStripPreset("full");
	for (const w of [40, 80, 160]) assert.doesNotMatch(stripPreview(w, plain).join("\n"), SLOP, `full at ${w}`);
	fresh();
});