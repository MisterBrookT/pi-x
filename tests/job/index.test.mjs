// @area job/subagents @speed pr
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PI_CODING_AGENT_DIR ??= await mkdtemp(join(tmpdir(), "phi-bg-agent-")); // the subagent settings write stays out of ~/.pi
import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import registerJob, { statusText, jobProgress, jobLabel } from "../../plugins/job/index.ts";
import { BACKGROUND_STATE_QUERY } from "../../plugins/core/background-state.ts";

const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;
const node = (script) => `${quote(process.execPath)} -e ${quote(script)}`;
const text = (result) => result.content.map((part) => part.text ?? "").join("\n");

function clock() {
	const pending = new Map();
	let next = 0;
	return {
		setTimeout(callback, delay) { const id = ++next; pending.set(id, { callback, delay }); return id; },
		clearTimeout(id) { pending.delete(id); },
		get delays() { return [...pending.values()].map(({ delay }) => delay); },
		fire() { const [id, item] = pending.entries().next().value ?? []; assert.ok(item, "expected a pending reminder"); pending.delete(id); item.callback(); },
	};
}

function harness(t, mode = "tui", timers, now, memory) {
	let tool, checkTool;
	const statuses = new Map();
	const handlers = new Map();
	const messages = [];
	const events = new EventEmitter();
	const bus = createEventBus();
	registerJob({
		events: bus,
		registerTool(value) { if (value.name === "check") { checkTool = value; return; } assert.equal(tool, undefined); tool = value; },
		on(name, handler) { handlers.set(name, handler); },
		sendMessage(message, options) { messages.push({ message, options }); events.emit("wake", message); },
	}, timers, now, memory);
	const ctx = {
		cwd: process.cwd(), mode, hasUI: true, sessionManager: SessionManager.inMemory(), thinkingLevel: "off",
		ui: { notify() {}, setStatus: (key, value) => { if (value === undefined) statuses.delete(key); else statuses.set(key, value); } },
	};
	const call = (args, signal) => tool.execute("test", validateToolArguments(tool, { type: "toolCall", id: "test", name: tool.name, arguments: args }), signal, undefined, ctx);
	handlers.get("session_start")({}, ctx);
	t.after(() => handlers.get("session_shutdown")());
	const check = (args) => checkTool.execute("c", validateToolArguments(checkTool, { type: "toolCall", id: "c", name: "check", arguments: args }), undefined, undefined, ctx);
	return { tool, checkTool, check, call, ctx, messages, handlers, bus, status: () => statuses.get("phi-background"), wake: () => once(events, "wake", { signal: AbortSignal.timeout(10000) }).then(([message]) => message) };
}

// The child blocks on an HTTP response controlled by the test, not a timing guess.
async function gate(t) {
	const requests = new EventEmitter();
	const server = createServer((_req, res) => requests.emit("request", res));
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => { server.closeAllConnections(); server.close(); });
	return {
		command: node(`require('node:http').get('http://127.0.0.1:${server.address().port}', r => r.pipe(process.stdout));`),
		request: () => once(requests, "request", { signal: AbortSignal.timeout(10000) }).then(([res]) => res),
	};
}

// brook 11-18: "i dont think we need every reminder after each turn". Running work never adds a line to the
// request and never shows a status row; the start result, ends, questions and the shared check carry it.
test("running jobs and subagents add nothing to each request and show no status row", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	const g = await gate(t);
	const base = [{ role: "user", content: "continue" }];
	const context = () => h.handlers.get("context")({ messages: base })?.messages ?? base;
	const requested = g.request();
	await h.call({ action: "start", command: g.command });
	const response = await requested;
	h.bus.emit("subagent:async-started", { id: "run-1", sessionId: h.ctx.sessionManager.getSessionId(), mode: "single", agents: ["scout"] });
	assert.equal(context(), base);
	assert.equal(h.messages.length, 0, "no status row");
	const old = { role: "custom", customType: "phi-background-status-shown", content: "[ACTIVE BACKGROUND WORK] x" };
	assert.deepEqual(h.handlers.get("context")({ messages: [...base, old] }).messages, base, "an old session's shown row stays out of the request");
	const wake = h.wake();
	response.end("done");
	await wake;
});

// brook 11-10: "just as we said 30->60->decide, is enough." The old 1/2/4/8-minute health checks are gone.
// brook 12-19: "15 -> 30 -> 60 -> 60 -> ..., repeating every 60 min while any wait stays open".
test("background quiet: no news for 15 min, then 30, then every 60; nothing else wakes", { timeout: 15000 }, async (t) => {
	const timers = clock();
	let now = 0;
	const h = harness(t, "tui", timers, () => now);
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: g.command, });
	await requested;
	assert.match(text(started), /check at \d\d:\d\d/);
	assert.deepEqual(timers.delays, [15 * 60_000], "first check after 15 min");
	now = 15 * 60_000; timers.fire();
	assert.equal(h.messages.length, 1);
	assert.match(h.messages[0].message.content, /Job 1 \(.*\): no news for 15 min/);
	assert.deepEqual(timers.delays, [30 * 60_000]);
	now = 45 * 60_000; timers.fire();
	assert.deepEqual(timers.delays, [60 * 60_000]);
	now = 105 * 60_000; timers.fire();
	assert.match(h.messages[2].message.content, /Next check \d\d:\d\d\.\n`check minutes=N` moves it\./);
	assert.doesNotMatch(h.messages[2].message.content, /used up/);
	assert.deepEqual(timers.delays, [60 * 60_000], "then every 60 while open");
	// brook 12-17: the next check is set on the check clock's own `check` tool, not a job action.
	await h.check({ minutes: 120 });
	assert.deepEqual(timers.delays, [120 * 60_000]);
	assert.ok(h.messages.every(({ message }) => message.customType === "phi-check"), "only quiet checks woke so far (11-11: the one shared check)");
	await h.call({ action: "stop", id: "1" });
	assert.deepEqual(timers.delays, [], "stopping clears the check");
});

test("one small tool returns before completion and wakes once with stdout and stderr", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	assert.equal(h.tool.name, "job");
	assert.match(h.tool.description, /ends, its result wakes the session/);
	assert.doesNotMatch(h.tool.description, /one shared check covers every open wait/);
	assert.match(h.checkTool.description, /Set the next check for everything open \(jobs, subagents, sessions\) in N minutes/);
	assert.match(h.tool.description, /kept across \/reload, stopped on exit/);
	assert.match(h.tool.description, /No stdin.*bash-only extension hooks/);
	assert.doesNotMatch(h.tool.description, /do other work|do not poll|start requires command/);
	assert.match(h.tool.parameters.properties.command.description, /required for start/);
	assert.match(h.tool.parameters.properties.id.description, /required for stop/);
	assert.ok(JSON.stringify({ description: h.tool.description, parameters: h.tool.parameters }).length / 3.7 < 400);
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: `${g.command}; printf stderr >&2` });
	assert.equal(started.details.state, "running");
	const response = await requested;
	assert.equal(h.messages.length, 0);
	const wake = h.wake();
	response.end("stdout\n");
	const message = await wake;
	assert.equal(message.details.state, "completed");
	assert.match(message.content, /stdout\nstderr/);
	assert.deepEqual(h.messages[0].options, { triggerTurn: true, deliverAs: "followUp" });
	assert.match(text(await h.call({ action: "output", id: started.details.id })), /completed/);
	assert.equal(h.messages.length, 1);
});

test("failures, timeouts, and invalid cwd produce a single failure wake", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	for (const [command, timeout, pattern] of [
		["printf broken >&2; exit 7", undefined, /broken[\s\S]*code 7/],
		[node("setInterval(() => {}, 1000)"), 0.1, /timed out/],
	]) {
		const wake = h.wake();
		await h.call({ action: "start", command, timeout });
		const message = await wake;
		assert.equal(message.details.state, "failed");
		assert.match(message.content, pattern);
	}
	h.ctx.cwd = join(tmpdir(), "phi-background-nonexistent", "cwd");
	const wake = h.wake();
	await h.call({ action: "start", command: "echo unused" });
	assert.equal((await wake).details.state, "failed");
	assert.equal(h.messages.length, 3);
});

test("stop kills a running command without waking the agent", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: g.command });
	const response = await requested;
	const disconnected = once(response, "close");
	const stopped = await h.call({ action: "stop", id: started.details.id });
	await disconnected;
	assert.equal(stopped.details.state, "stopped");
	assert.equal(h.messages.length, 0);
	assert.equal((await h.call({ action: "stop", id: started.details.id })).details.state, "stopped");
});

test("shutdown and branch navigation clean jobs and suppress stale completion", { timeout: 15000 }, async (t) => {
	for (const event of ["session_shutdown", "session_tree"]) {
		const h = harness(t);
		const g = await gate(t);
		const requested = g.request();
		await h.call({ action: "start", command: g.command });
		const response = await requested;
		const disconnected = once(response, "close");
		await h.handlers.get(event)();
		await disconnected;
		assert.equal(h.messages.length, 0);
		if (event === "session_shutdown") await assert.rejects(h.call({ action: "output" }), /closing/);
		else assert.equal(text(await h.call({ action: "output" })), "No jobs.");
	}
});

test("large output stays bounded and the complete log is readable", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	const wake = h.wake();
	const started = await h.call({ action: "start", command: node("process.stdout.write('line\\n'.repeat(20000))") });
	const message = await wake;
	assert.ok(Buffer.byteLength(message.content) < 6000);
	const status = await h.call({ action: "output", id: started.details.id });
	assert.ok(Buffer.byteLength(text(status)) < 53000);
	assert.ok(status.details.fullOutputPath);
	t.after(() => rm(status.details.fullOutputPath, { force: true }));
	assert.equal(await readFile(status.details.fullOutputPath, "utf8"), "line\n".repeat(20000));
});

test("command cwd and Pi session environment use the real public Bash definition", async (t) => {
	const h = harness(t);
	const dir = await mkdtemp(join(tmpdir(), "phi-background-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	h.ctx.cwd = dir;
	const wake = h.wake();
	await h.call({ action: "start", command: node("console.log(process.cwd(), process.env.PI_SESSION_ID)") });
	const message = await wake;
	assert.ok(message.content.includes(dir));
	assert.ok(message.content.includes(h.ctx.sessionManager.getSessionId()));
});

test("keeps only the latest 32 jobs and bounds long command previews", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	for (let i = 0; i < 33; i++) {
		const wake = h.wake();
		await h.call({ action: "start", command: `: # ${"x".repeat(8000)}` });
		assert.ok((await wake).content.length < 1000);
	}
	await assert.rejects(h.call({ action: "output", id: "1" }), /Unknown/);
	assert.equal((await h.call({ action: "output", id: "33" })).details.state, "completed");
	const listing = text(await h.call({ action: "output" }));
	assert.equal(listing.match(/Job /g).length, 32);
	assert.ok(listing.length < 10000);
});

test("validates inputs, refuses ephemeral modes, and limits concurrent jobs", async (t) => {
	const h = harness(t);
	for (const args of [{ action: "start" }, { action: "start", command: " " }, { action: "stop" }, { action: "output", id: "missing" }, { action: "start", command: "x", timeout: -1 }]) {
		await assert.rejects(async () => h.call(args));
	}
	await assert.rejects(h.call({ action: "start", command: "echo no" }, AbortSignal.abort()), /abort/i);
	for (const mode of ["print", "json"]) {
		h.ctx.mode = mode;
		await assert.rejects(h.call({ action: "start", command: "echo no" }), /persistent/);
	}
	h.ctx.mode = "rpc";
	for (let i = 0; i < 4; i++) await h.call({ action: "start", command: node("setInterval(() => {}, 1000)") });
	await assert.rejects(h.call({ action: "start", command: "echo no" }), /At most 4/);
	assert.equal(text(await h.call({ action: "output" })).match(/running/g).length, 4);
});

test("the footer status counts running jobs and clears when they finish", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	assert.equal(h.status(), undefined);
	const g = await gate(t);
	const first = g.request();
	await h.call({ action: "start", command: g.command });
	await first;
	assert.match(h.status(), /^1 job running, check \d\d:\d\d$/);
	const second = g.request();
	await h.call({ action: "start", command: g.command });
	const response = await second;
	assert.match(h.status(), /^2 jobs running, check \d\d:\d\d$/);
	const wake = h.wake();
	response.end("done\n");
	await wake;
	assert.match(h.status(), /^1 job running, check \d\d:\d\d$/);
	const stopped = await h.call({ action: "stop", id: "1" });
	assert.equal(stopped.details.state, "stopped");
	assert.equal(h.status(), undefined);
});

test("footer shows the next quiet check", { timeout: 15000 }, async (t) => {
	const h = harness(t, "tui");
	const g = await gate(t);
	g.request();
	await h.call({ action: "start", command: g.command });
	assert.match(h.status(), /^1 job running, check \d\d:\d\d$/);
	await h.call({ action: "stop", id: "1" });
});

test("footer status names shells and agents together", () => {
	assert.equal(statusText(1, 0, Date.parse("2026-11-09T14:20:00")), "1 job running, check 14:20");
	assert.equal(statusText(0, 0), undefined);
	assert.equal(statusText(1, 0), "1 job running");
	assert.equal(statusText(2, 1), "2 jobs + 1 agent running");
	assert.equal(statusText(0, 3), "3 agents running");
});

test("completion always wakes the agent with the result", { timeout: 15000 }, async (t) => {
	const h = harness(t, "tui");
	const g = await gate(t);
	const requested = g.request();
	const started = await h.call({ action: "start", command: g.command });
	assert.match(started.content[0].text, /set that step's job to 1/, "a todo step can wait on the job (todo kept, brook 11-25)");
	assert.match(h.status(), /^1 job running, check \d\d:\d\d$/);
	const response = await requested;
	const wake = h.wake();
	response.end("done");
	await wake;
	assert.equal(h.messages.at(-1).options.triggerTurn, true);
	assert.match(h.messages.at(-1).message.content, /Continue the existing task/);
});

test("state query reports the earliest next quiet check, and changes are announced", async (t) => {
	const timers = clock();
	const h = harness(t, "tui", timers);
	const { BACKGROUND_CHANGED } = await import("../../plugins/core/background-state.ts");
	let changed = 0;
	h.bus.on(BACKGROUND_CHANGED, () => { changed++; });
	const g = await gate(t);
	const before = Date.now();
	await h.call({ action: "start", command: g.command, });
	const state = { running: 0 };
	h.bus.emit(BACKGROUND_STATE_QUERY, state);
	assert.equal(state.running, 1);
	assert.ok(state.nextLook >= before + 900_000 && state.nextLook <= Date.now() + 900_000, "next check is 15 min out");
	assert.ok(changed > 0, "starting a job announces a change so the phone refreshes");
	await h.call({ action: "stop", id: "1" });
	const after = { running: 0 };
	h.bus.emit(BACKGROUND_STATE_QUERY, after);
	assert.equal(after.running, 0);
	assert.equal(after.nextLook, undefined);
});

test("the agent is told the next check time, so it can tell Brook", async (t) => {
	const timers = clock();
	let now = Date.now();
	const h = harness(t, "tui", timers, () => now);
	const g = await gate(t);
	const started = text(await h.call({ action: "start", command: g.command }));
	now += 30 * 60_000;
	assert.match(started, /check at \d\d:\d\d/);
	timers.fire();
	assert.match(h.messages.at(-1).message.content, /no news for \d+ min, still running\.[\s\S]*Next check \d\d:\d\d/);
	await h.call({ action: "stop", id: "1" });
});

test("/reload keeps a running job: the new instance gets its result and quiet checks", async (t) => {
	const sm = SessionManager.inMemory();
	const make = () => {
		let tool; const handlers = new Map(); const messages = []; const events = new EventEmitter(); const statuses = new Map();
		registerJob({
			events: createEventBus(),
			registerTool(v) { tool = v; }, on(n, h) { handlers.set(n, h); },
			sendMessage(m, o) { messages.push({ message: m, options: o }); events.emit("wake", m); },
		});
		const ctx = { cwd: process.cwd(), mode: "tui", hasUI: true, sessionManager: sm, thinkingLevel: "off",
			ui: { notify() {}, setStatus: (k, v) => { if (v === undefined) statuses.delete(k); else statuses.set(k, v); } } };
		handlers.get("session_start")({}, ctx);
		const call = (args) => tool.execute("t", validateToolArguments(tool, { type: "toolCall", id: "t", name: tool.name, arguments: args }), undefined, undefined, ctx);
		return { handlers, messages, call, ctx, status: () => statuses.get("phi-background"), wake: () => once(events, "wake", { signal: AbortSignal.timeout(10000) }).then(([m]) => m) };
	};
	const g = await gate(t);
	const a = make();
	await a.call({ action: "start", command: g.command });
	await a.handlers.get("session_shutdown")({ reason: "reload" }, a.ctx);
	const b = make();
	t.after(() => b.handlers.get("session_shutdown")({ reason: "quit" }, b.ctx));
	assert.match(text(await b.call({ action: "output" })), /Job 1: running/, "the job is still running after reload");
	assert.match(b.status() ?? "", /1 job/);
	const res = await g.request();
	const woke = b.wake();
	res.end("done after reload");
	const msg = await woke;
	assert.match(msg.content, /Job 1: completed/);
	assert.match(msg.content, /done after reload/);
	assert.equal(a.messages.filter((m) => m.message.customType === "phi-background").length, 0, "the old instance stays silent");
	assert.match(text(await b.call({ action: "start", command: "true" })), /Job 2:/, "ids continue after reload");
});

test("quit still stops running jobs", async (t) => {
	const h = harness(t);
	const g = await gate(t);
	await h.call({ action: "start", command: g.command });
	await h.handlers.get("session_shutdown")({ reason: "quit" }, h.ctx);
	assert.match(text(await (async () => { try { return await h.call({ action: "output" }); } catch (e) { return { content: [{ text: e.message }] }; } })()), /closing|No jobs/);
});

test("job progress: last N/M in recent output, tqdm or plain; nothing parseable keeps the old text", () => {
  assert.equal(jobProgress(" 12%|##   | 12/100 [00:03<00:20]\r 40%|####  | 40/100 [00:09<00:12]"), "40/100");
  assert.equal(jobProgress("progress 7/20\nprogress 8/20\n"), "8/20");
  assert.equal(jobProgress("date 2026/11/01 and 3/1 and 1/1"), undefined);
  assert.equal(jobProgress("nothing here"), undefined);
  assert.equal(jobLabel("cd /x && PYTHONPATH=. python3 scripts/rerun.py --n 100"), "rerun");
  assert.equal(jobLabel("npm run bench"), "bench");
  // brook 11-17: a quoted awk program after the work was labelled "(')"; the label names the work.
  assert.equal(jobLabel("cd ~/x && git checkout -q -- .shots; npm run check > /tmp/a.log 2>&1; grep -E 'x' /tmp/a.log | tail -2; awk '/a/{f=1} f && /^b/' /tmp/a.log"), "check");
  assert.equal(statusText(1, 0, undefined, "rerun 40/100"), "rerun 40/100");
  assert.equal(statusText(2, 1, undefined, "rerun 40/100"), "2 jobs + 1 agent running, rerun 40/100");
  assert.equal(statusText(1, 0, undefined, undefined), "1 job running");
});

test("a running job that prints N/M reports it to the status row and the shared state", async t => {
  const h = harness(t);
  await h.call({ action: "start", command: node("console.log('progress 40/100'); setTimeout(()=>{}, 3000)") });
  const deadline = Date.now() + 4000;
  let state;
  while (Date.now() < deadline) { state = { running: 0 }; h.bus.emit(BACKGROUND_STATE_QUERY, state); if (state.progress) break; await new Promise(r => setTimeout(r, 50)); }
  assert.match(state.progress ?? "", /40\/100/);
  assert.match(h.status() ?? "", /40\/100, check \d\d:\d\d$/);
  await h.call({ action: "stop", id: "1" });
});


// brook 11-14 ("check every 30 seconds ... seems a bit like hard code"): a worker starting or ending says so at once
// (BACKGROUND_CHANGED), so chat's busy flips on the event, not on its slow safety tick.
test("worker start and end emit background-changed at once", (t) => {
	const h = harness(t);
	const sessionId = h.ctx.sessionManager.getSessionId();
	let n = 0; h.bus.on("phi:background-changed", () => n++);
	h.bus.emit("subagent:async-started", { id: "w1", sessionId, agent: "worker" });
	const afterStart = n; assert.ok(afterStart >= 1, "start emits");
	h.bus.emit("subagent:async-complete", { id: "w1", sessionId });
	assert.ok(n > afterStart, "end emits, no tick needed");
});

// brook 11-14 (news-infra pane: "2 agents running" over 4 worker rows): the count is running children, the same rows
// the helper lines draw. One parallel run of 3 + one single run reads "4 agents running"; the rows agree.
test("one parallel run of 3 + one single run: 4 agents running, same as the worker rows", async (t) => {
	const { runningAgents } = await import("../../plugins/core/subagent-line.ts");
	const { widgetRows } = await import("../../plugins/subagents/subagent-widget.ts");
	const jobs = [
		{ asyncId: "8a1e1bec", mode: "workflow", status: "running", startedAt: 1, steps: [{ agent: "worker", status: "running", runId: "c1" }, { agent: "worker", status: "running", runId: "c2" }, { agent: "scout", status: "running", runId: "c3" }] },
		{ asyncId: "c1", mode: "single", status: "running" }, { asyncId: "c2", mode: "single", status: "running" }, { asyncId: "c3", mode: "single", status: "running" },
		{ asyncId: "e5c808f1", mode: "single", status: "running", steps: [{ agent: "worker", status: "running" }] },
	];
	assert.equal(runningAgents(jobs), 4);
	assert.equal(widgetRows(jobs).length, 4, "rows agree");
	const h = harness(t);
	const sessionId = h.ctx.sessionManager.getSessionId();
	h.bus.emit("subagent:async-started", { id: "8a1e1bec", sessionId, mode: "workflow", agents: ["worker", "worker", "scout"] });
	h.bus.emit("subagent:async-started", { id: "e5c808f1", sessionId, agent: "worker" });
	h.bus.emit("phi:subagent-jobs-seen", jobs);
	const { statusText } = await import("../../plugins/job/index.ts");
	assert.equal(statusText(0, 4), "4 agents running");
	const state = { running: 0, subagents: 0 }; h.bus.emit("phi:background-state:query", state);
	assert.equal(state.subagents, 4, "chat busy and the phone read the same count");
});

// brook 11-25 (CHANGELOG 11-25 workspace): "Cron job" = a background job. The phone inspector lists every job the session
// remembers (id, command, state, started, exit, last output line), via the shared background-state query.
test("background state lists jobs for the phone inspector: state, exit code and last line", { timeout: 15000 }, async (t) => {
	const h = harness(t);
	const wake = h.wake();
	await h.call({ action: "start", command: "printf 'one\\ntwo\\n'; exit 3" });
	await wake;
	const state = { running: 0 };
	h.bus.emit(BACKGROUND_STATE_QUERY, state);
	assert.equal(state.jobs.length, 1);
	const [job] = state.jobs;
	assert.deepEqual([job.id, job.state, job.exit, job.label], ["1", "failed", 3, "printf"]);
	assert.ok(job.started > 0 && job.ended >= job.started);
	assert.match(job.tail, /one\ntwo/);
	assert.match(job.last, /code 3/);
});

// brook 12-18: "a memory guard on `job`. Background jobs above a cap (e.g. 4 GB RSS for the process tree, set in config)
// get a warning to their session, then get killed at a hard cap; the end message says why."
test("memory guard: a job's process tree above warnGB warns its session once; above killGB it is killed and the end says why", { timeout: 15000 }, async (t) => {
	const GB = 2 ** 20, reads = [];
	let kb = 1 * GB;
	const read = async (pid) => { reads.push(pid); return { kb, procs: 1 }; };
	const h = harness(t, "tui", undefined, undefined, { read, knobs: () => ({ warnGB: 4, killGB: 8, everySeconds: 1, maxProcs: 64, heavySlots: 2 }), tickMs: 20 });
	const started = await h.call({ action: "start", command: "sleep 30" });
	await new Promise(r => setTimeout(r, 120));
	assert.ok(reads.length > 0 && reads.every(p => Number.isInteger(p) && p > 1), "the guard reads the job shell's own pid");
	assert.equal(h.messages.length, 0, "under the warn cap: nothing");
	kb = 5 * GB;
	const warning = await h.wake();
	assert.match(warning.content, /Job 1 uses 5\.0 GB of memory, above 4 GB/);
	await new Promise(r => setTimeout(r, 100));
	assert.equal(h.messages.length, 1, "warned once");
	kb = 9 * GB;
	const end = await h.wake();
	assert.match(end.content, /Job 1: failed \(killed: its processes used 9\.0 GB of memory, above the 8 GB cap/);
	assert.equal((await h.call({ action: "output", id: started.details.id })).details.state, "failed");
});

test("memory guard: the real reader sums a process tree's RSS", async () => {
	const { psTree } = await import("../../plugins/job/memory.ts");
	const { kb } = await psTree(process.pid);
	assert.ok(kb > 1000, `node itself uses some memory (${kb} KB)`);
	assert.equal(await psTree(999999), undefined);
});
