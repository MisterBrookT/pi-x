// @area tools @speed commit
// brook 12-19 (via desk, ~/.phi/workers/session-global-unit.md): "Delegating work to an already-running session ... has no
// first-class path in `session`, so it bypasses the 30/60 check clock and disappears from the strip." And:
// "`plugins/footer/status-text.ts` only shows `CHECK_STATUS` (`check HH:MM`) when `text.jobs` is non-empty, so even
// `session start` waits are hidden from the Mac & phone strip whenever no local `job` or `subagent` is running."
// Wanted: "delegating to an already-live session -> arms 30/60 clock -> renders in Mac & phone strip with zero local
// jobs -> clears on `done:` or session exit -> survives `/reload`." Decided: `session assign` (name, task) sends the task
// through chat's send and tracks it like a started session; `drop` stops tracking without a done.
// Steer (tools, 12-19): shared/strip-line.ts splits the row on commas, so several names read "tools and research" or
// "tools + 2", never "tools, research".
import { createServer } from "node:http";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PI_CODING_AGENT_DIR ??= mkdtempSync(join(tmpdir(), "phi-session-agent-"));
process.env.PHI_HOME ??= mkdtempSync(join(tmpdir(), "phi-session-home-"));
const { createEventBus, SessionManager } = await import("@earendil-works/pi-coding-agent");
const { validateToolArguments } = await import("@earendil-works/pi-ai");
const { default: registerJob } = await import("../../plugins/job/index.ts");
const { default: registerSession } = await import("../../plugins/session/index.ts");
const { registerServices } = await import("../../plugins/remote/session/services.ts");
const { statusRowText } = await import("../../plugins/footer/status-text.ts");
const { stripParts } = await import("../../plugins/shared/strip-line.ts");

const text = (r) => r.content.map((p) => p.text ?? "").join("\n");
function fakeTimers() {
	const pending = new Map(); let n = 0;
	return {
		setTimeout(cb, delay) { const id = ++n; pending.set(id, { cb, delay }); return id; },
		clearTimeout(id) { pending.delete(id); },
		get delays() { return [...pending.values()].map((x) => x.delay); },
		fire() { const [id, x] = pending.entries().next().value; pending.delete(id); x.cb(); },
	};
}

/** One Pi process: job + session plugins, a UI status map, a fake board and chat send. `sm` reuses a session (a /reload). */
async function harness({ sm = SessionManager.inMemory(), board = [], sent = [] } = {}) {
	const tools = new Map(), handlers = new Map(), messages = [], statuses = new Map();
	const timers = fakeTimers(); let now = 0;
	const pi = {
		events: createEventBus(),
		registerTool: (t) => tools.set(t.name, t), registerMessageRenderer() {}, registerCommand() {},
		on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]),
		sendMessage: (m, o) => messages.push({ m, o }),
		appendEntry: (customType, data) => sm.appendCustomEntry(customType, data),
		getSessionName: () => "desk",
	};
	registerJob(pi, timers, () => now);
	registerServices(pi, [process.cwd()]);
	registerSession(pi, { spawn: async () => {}, board: () => board, desk: () => undefined, now: () => now, send: (from, to, t) => { sent.push({ from, to, text: t }); } });
	const ctx = { cwd: "/tmp", mode: "tui", hasUI: true, sessionManager: sm,
		ui: { notify() {}, setStatus: (k, v) => { if (v === undefined) statuses.delete(k); else statuses.set(k, v); } } };
	for (const h of handlers.get("session_start")) await h({}, ctx);
	const call = (name, args) => { const t = tools.get(name); return t.execute("t", validateToolArguments(t, { type: "toolCall", id: "t", name, arguments: args }), undefined, undefined, ctx); };
	const emit = (ev, e) => Promise.all((handlers.get(ev) ?? []).map((h) => h(e, ctx)));
	const chat = (from, t) => emit("message_end", { message: { role: "custom", customType: "phi-chat", details: { from, text: t } } });
	return { call, emit, chat, board, sent, timers, messages, statuses, sm, row: () => statusRowText(statuses), setNow: (t) => { now = t; } };
}

/** A hub on a free port that answers every call with `answer`; its calls, and the env that points session end at it. */
async function fakeHub(t, answer, onCall = () => {}) {
	const calls = [], dir = mkdtempSync(join(tmpdir(), "phi-session-token-")), old = { PHI_REMOTE_PORT: process.env.PHI_REMOTE_PORT, PHI_REMOTE_TOKEN_PATH: process.env.PHI_REMOTE_TOKEN_PATH };
	const hub = createServer((req, res) => { let body = ""; req.on("data", d => { body += d; }); req.on("end", () => { calls.push([req.method, req.url, body]); onCall(req.url); res.end(answer); }); });
	await new Promise(ok => hub.listen(0, "127.0.0.1", ok));
	writeFileSync(join(dir, "token"), "test-token");
	Object.assign(process.env, { PHI_REMOTE_PORT: String(hub.address().port), PHI_REMOTE_TOKEN_PATH: join(dir, "token") });
	t.after(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
	return calls;
}

test("session end closes an idle target through the hub", async t => {
	const board = [], calls = await fakeHub(t, '{"meta":{"busy":false,"jobs":0,"subagents":[]}}', url => { if (url.endsWith("/action")) board.splice(0, 1); });
	const h = await harness({ board });
	board.push({ name: "tools", session: "target" });
	assert.match(text(await h.call("session", { action: "end", name: "tools" })), /Ended tools/);
	assert.deepEqual(calls, [["GET", "/api/sessions/target", ""], ["POST", "/api/sessions/target/action", '{"action":"close"}']]);
});

for (const [what, answer, why] of [["a busy target", '{"meta":{"busy":true,"jobs":0,"subagents":[]}}', /busy/], ["a target whose state cannot be read", "<html>", /no readable state/]])
	test(`session end refuses ${what} before calling close`, async t => {
		const calls = await fakeHub(t, answer), h = await harness({ board: [{ name: "tools", session: "target" }] });
		await assert.rejects(h.call("session", { action: "end", name: "tools" }), why);
		assert.equal(calls.length, 1);
	});

test("assign to a live session sends the task through chat and arms the 30 min check", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	const r = await h.call("session", { action: "assign", name: "tools", task: "ship the session unit" });
	assert.match(text(r), /tools/);
	assert.deepEqual(h.sent.map((s) => [s.from, s.to, s.text]), [["desk", "tools", "ship the session unit"]]);
	assert.deepEqual(h.timers.delays, [30 * 60_000]);
	h.setNow(30 * 60_000); h.timers.fire();
	assert.match(h.messages.at(-1).m.content, /Session tools \(assigned \d\d:\d\d: ship the session unit\): no done: yet, 30 min\./);
	assert.match(text(await h.call("session", { action: "list" })), /tools \(assigned.*\): live/);
});

test("only a tracked session's nonempty progress report resets its check", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	await h.call("session", { action: "assign", name: "tools", task: "ship" });
	const minute = 60_000;
	h.setNow(30 * minute); h.timers.fire();
	h.setNow(40 * minute);
	await h.chat("tools", "progress:   ");
	await h.chat("stranger", "progress: irrelevant");
	assert.deepEqual(h.timers.delays, [30 * minute], "neither message re-arms the current timer");
	await h.chat("tools", "progress: tests pass; checking integration");
	assert.deepEqual(h.timers.delays, [30 * minute]);
	h.setNow(70 * minute); h.timers.fire();
	assert.match(h.messages.at(-1).m.content, /Next check/);
	h.setNow(100 * minute); h.timers.fire();
	assert.match(h.messages.at(-1).m.content, /The lead decides/);
	assert.deepEqual(h.timers.delays, []);
});

test("the status row says 'Waiting on tools' and 'check HH:MM' with zero jobs and subagents; stripParts gives a waits and a check part", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	await h.call("session", { action: "assign", name: "tools", task: "x" });
	assert.equal(h.statuses.has("phi-background"), false, "no job or subagent runs");
	assert.match(h.row(), /^Waiting on tools, check \d\d:\d\d$/);
	const parts = stripParts({ status: h.row() });
	assert.deepEqual(parts.map((p) => p[0]), ["waits", "jobs"]);
	assert.equal(parts[0][1], "waiting on tools");
	assert.match(parts[1][1], /^check \d\d:\d\d$/);
});

test("two and three sessions: 'tools and research', 'tools + 2'; never a comma between names", async () => {
	const h = await harness({ board: [{ name: "tools" }, { name: "research" }, { name: "ml" }] });
	await h.call("session", { action: "assign", name: "tools", task: "a" });
	await h.call("session", { action: "assign", name: "research", task: "b" });
	assert.deepEqual(stripParts({ status: h.row() }).map((p) => p[1]).slice(0, 1), ["waiting on tools and research"]);
	await h.call("session", { action: "assign", name: "ml", task: "c" });
	assert.deepEqual(stripParts({ status: h.row() }).map((p) => p[1]).slice(0, 1), ["waiting on tools + 2"]);
});

test("a 'done:' chat from it clears it and the row empties", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	await h.call("session", { action: "assign", name: "tools", task: "x" });
	await h.chat("tools", "fyi: halfway");
	assert.match(h.row() ?? "", /Waiting on tools/);
	await h.chat("tools", "done: shipped");
	assert.equal(h.row(), undefined);
	assert.deepEqual(h.timers.delays, []);
	assert.match(text(await h.call("session", { action: "list" })), /tools .*: done/);
});

test("leaving the board clears it", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	await h.call("session", { action: "assign", name: "tools", task: "x" });
	h.board.pop();
	assert.match(text(await h.call("session", { action: "list" })), /tools .*: stopped/);
	assert.equal(h.row(), undefined);
	await assert.rejects(h.call("check", { minutes: 5 }), /Nothing open/);
});

test("/reload: a new instance from the same session entries restores it, row and clock", async () => {
	const board = [{ name: "tools" }];
	const a = await harness({ board });
	await a.call("session", { action: "assign", name: "tools", task: "x" });
	const b = await harness({ sm: a.sm, board });
	assert.match(text(await b.call("session", { action: "list" })), /tools \(assigned.*\): live/);
	assert.match(b.row(), /^Waiting on tools, check \d\d:\d\d$/);
	await b.chat("tools", "done: ok");
	const c = await harness({ sm: a.sm, board });
	assert.equal(c.row(), undefined, "a done stays done after the next reload");
});

test("assign to a session that is not running fails loudly and sends nothing", async () => {
	const h = await harness({ board: [] });
	await assert.rejects(h.call("session", { action: "assign", name: "tools", task: "x" }), /tools is not running; use chat send with wake:true or start it/);
	assert.equal(h.sent.length, 0);
	assert.equal(h.row(), undefined);
});

test("drop stops tracking without a done", async () => {
	const h = await harness({ board: [{ name: "tools" }] });
	await h.call("session", { action: "assign", name: "tools", task: "x" });
	await h.call("session", { action: "drop", name: "tools" });
	assert.equal(h.row(), undefined);
	assert.deepEqual(h.timers.delays, []);
	const c = await harness({ sm: h.sm, board: h.board });
	assert.equal(c.row(), undefined, "a drop holds across /reload");
	await assert.rejects(h.call("session", { action: "drop", name: "nobody" }), /not tracked/);
});
