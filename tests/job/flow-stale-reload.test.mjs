// @area job/subagents @speed pr
// @passes-on-base brook 2026-12-10 (timer never crashes): one assertion removed (other errors are now logged, not rethrown)
// brook 11-12 23:17 (via 4u): a Pi session crashed, "pi exiting due to uncaughtException: This extension ctx is stale
// after session replacement or reload" at showStatus <- update <- bash emitOutputUpdate <- Socket.handleData.
// A job started before /reload keeps printing; its output callback belonged to the old plugin instance and used that
// instance's pi, which Pi invalidates on reload. Rule: an old instance goes quiet after reload (never throws from a
// socket/timer callback), and the NEW instance shows the job's progress and gets its result.
import assert from "node:assert/strict";
import test from "node:test";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PI_CODING_AGENT_DIR ??= await mkdtemp(join(tmpdir(), "phi-bg-stale-"));
import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import registerBackground from "../../plugins/job/index.ts";
import { isStale } from "../../plugins/shared/host-services.ts";
import { quiet, quietly } from "../../plugins/shared/stale.ts";

const STALE = "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload().";
const text = (result) => result.content.map((part) => part.text ?? "").join("\n");

/** One plugin instance on a fake Pi that goes stale like the real one: after invalidate(), pi and ctx throw. */
function instance(sm) {
	let tool, stale = false; const handlers = new Map(), messages = [], events = new EventEmitter(), statuses = new Map(), bus = createEventBus();
	const live = () => { if (stale) throw new Error(STALE); };
	registerBackground({
		events: { emit: (c, d) => { live(); bus.emit(c, d); }, on: (c, h) => { live(); return bus.on(c, h); } },
		registerMessageRenderer() {}, registerTool(v) { tool = v; }, on(n, h) { handlers.set(n, h); },
		sendMessage(m, o) { live(); messages.push({ message: m, options: o }); events.emit("wake", m); },
	});
	const ctx = { cwd: process.cwd(), mode: "tui", get hasUI() { live(); return true; }, sessionManager: sm, thinkingLevel: "off",
		ui: { notify() { live(); }, setStatus: (k, v) => { live(); if (v === undefined) statuses.delete(k); else statuses.set(k, v); } } };
	handlers.get("session_start")({}, ctx);
	const call = (args) => tool.execute("t", validateToolArguments(tool, { type: "toolCall", id: "t", name: tool.name, arguments: args }), undefined, undefined, ctx);
	return { handlers, messages, call, ctx, invalidate: () => { stale = true; }, status: () => statuses.get("phi-background"),
		wake: () => once(events, "wake", { signal: AbortSignal.timeout(10000) }).then(([m]) => m) };
}

/** A child that prints whatever the test sends it, chunk by chunk, until the test ends the response. */
async function feed(t) {
	const requests = new EventEmitter();
	const server = createServer((_req, res) => requests.emit("request", res));
	server.listen(0, "127.0.0.1"); await once(server, "listening");
	t.after(() => { server.closeAllConnections(); server.close(); });
	const script = `require('node:http').get('http://127.0.0.1:${server.address().port}', r => r.pipe(process.stdout))`;
	return { command: `'${process.execPath}' -e "${script}"`, request: () => once(requests, "request", { signal: AbortSignal.timeout(10000) }).then(([res]) => res) };
}
const until = async (check, label) => { const end = Date.now() + 8000; while (!check()) { if (Date.now() > end) throw new Error(`timed out: ${label}`); await new Promise(r => setTimeout(r, 20)); } };

test("a job that prints progress after /reload does not crash Pi; the new instance shows the progress and gets the result", async (t) => {
	const crashes = []; const onCrash = e => crashes.push(e);
	process.on("uncaughtException", onCrash); t.after(() => process.off("uncaughtException", onCrash));
	const sm = SessionManager.inMemory(), f = await feed(t);
	const a = instance(sm);
	await a.call({ action: "start", command: f.command });
	const res = await f.request();
	res.write("step 1/10\n");
	await until(() => /1\/10/.test(a.status() ?? ""), "progress before reload");
	// /reload: the old instance hands the job over, Pi invalidates its pi and ctx, the new instance starts.
	await a.handlers.get("session_shutdown")({ reason: "reload" }, a.ctx);
	a.invalidate();
	const b = instance(sm);
	t.after(() => b.handlers.get("session_shutdown")({ reason: "quit" }, b.ctx));
	res.write("step 2/10\n");
	await until(() => /2\/10/.test(b.status() ?? ""), "the new instance shows the job's new progress");
	assert.deepEqual(crashes.map(String), [], "no uncaught stale-ctx error from the job's output callback");
	const woke = b.wake();
	res.end("step 10/10\n");
	assert.match((await woke).content, /Job 1: completed/);
	assert.deepEqual(crashes.map(String), []);
	assert.equal(a.messages.length, 0, "the old instance stays silent");
});

test("a job that prints between the old instance's shutdown and the new instance's start is quiet too", async (t) => {
	const crashes = []; const onCrash = e => crashes.push(e);
	process.on("uncaughtException", onCrash); t.after(() => process.off("uncaughtException", onCrash));
	const sm = SessionManager.inMemory(), f = await feed(t);
	const a = instance(sm);
	await a.call({ action: "start", command: f.command });
	const res = await f.request();
	await a.handlers.get("session_shutdown")({ reason: "reload" }, a.ctx);
	a.invalidate();
	res.write("step 3/10\n"); // no new instance yet
	await new Promise(r => setTimeout(r, 400));
	assert.deepEqual(crashes.map(String), []);
	const b = instance(sm);
	t.after(() => b.handlers.get("session_shutdown")({ reason: "quit" }, b.ctx));
	assert.match(text(await b.call({ action: "output" })), /Job 1: running/);
	assert.match(b.status() ?? "", /3\/10/, "progress printed during the gap is shown once the new instance starts");
	const woke = b.wake(); res.end("done\n");
	assert.match((await woke).content, /Job 1: completed/);
});

// brook 12-10: other errors are no longer rethrown either; they are logged (tests/core/flow-timer-never-crashes.test.mjs).
test("the shared helper swallows the stale-instance error", () => {
	assert.equal(isStale(new Error(STALE)), true);
	assert.equal(isStale(new Error("boom")), false);
	assert.equal(quiet(() => { throw new Error(STALE); }), undefined);
	assert.equal(quiet(() => 7), 7);
	const f = quietly((a, b) => { if (a) throw new Error(STALE); return b; });
	assert.equal(f(true, 1), undefined); assert.equal(f(false, 2), 2);
});

// A stale pi cannot be asked where to report, so the stale error is dropped; any other error is still surfaced, even from a stale pi.
test("the shared guard drops stale errors but surfaces every other callback error", async () => {
	const { guard } = await import("../../plugins/shared/host-services.ts");
	const reported = [], stalePi = { events: { emit() { throw new Error(STALE); } } };
	const livePi = { events: { emit: (name, services) => { if (name === "phi:services:query") services.reportCallbackError = e => reported.push(String(e.message)); } } };
	assert.equal(guard(() => { throw new Error(STALE); }, stalePi), undefined);
	assert.equal(guard(() => { throw new Error(STALE); }, livePi), undefined);
	assert.deepEqual(reported, [], "stale is never reported");
	guard(() => { throw new Error("boom"); }, livePi);
	assert.deepEqual(reported, ["boom"], "other errors reach the host's reporter");
	const logged = [], original = console.error; console.error = (e) => logged.push(String(e.message ?? e));
	try {
		guard(() => { throw new Error("boom 2"); }, stalePi);
		guard(() => { throw new Error("boom 3"); });
	} finally { console.error = original; }
	assert.deepEqual(logged, ["boom 2", "boom 3"], "without a reachable host the error goes to console.error");
});

// "background jobs are meant to survive /reload, so make sure the new instance still tracks the job" (4u for brook 11-12):
// a job that ENDS in the gap (old instance closed, new one not started) must still report, once, from the new instance.
test("a job that finishes during the reload gap still reports its result from the new instance, once", async (t) => {
	const crashes = []; const onCrash = e => crashes.push(e);
	process.on("uncaughtException", onCrash); t.after(() => process.off("uncaughtException", onCrash));
	const sm = SessionManager.inMemory(), f = await feed(t);
	const a = instance(sm);
	await a.call({ action: "start", command: f.command });
	const res = await f.request();
	await a.handlers.get("session_shutdown")({ reason: "reload" }, a.ctx);
	a.invalidate();
	res.end("finished in the gap\n");
	await new Promise(r => setTimeout(r, 600)); // the child exits and the old closure runs its end path
	assert.deepEqual(crashes.map(String), []);
	const b = instance(sm);
	t.after(() => b.handlers.get("session_shutdown")({ reason: "quit" }, b.ctx));
	await until(() => b.messages.some(m => m.message.customType === "phi-background"), "the result reaches the new instance");
	const got = b.messages.filter(m => m.message.customType === "phi-background");
	assert.equal(got.length, 1);
	assert.match(got[0].message.content, /Job 1: completed/);
	assert.match(got[0].message.content, /finished in the gap/);
	assert.equal(a.messages.length, 0);
	assert.equal(b.status(), undefined, "nothing is shown as running");
});

// The same rule for every plugin (4u for brook 11-12: "one shared helper rather than try/catch in each place"):
// a named interval and the session's check clock are armed by one instance and can fire after it went stale.
test("a named interval whose instance went stale does not throw from its tick", async () => {
	const { singleInterval, stopSingle } = await import("../../plugins/core/single-timer.ts");
	const crashes = []; const onCrash = e => crashes.push(e);
	process.on("uncaughtException", onCrash);
	let ticks = 0;
	const h = singleInterval("stale-test", () => { ticks++; throw new Error(STALE); }, 5);
	await until(() => ticks >= 2, "the interval ticks");
	stopSingle("stale-test", h);
	process.off("uncaughtException", onCrash);
	assert.deepEqual(crashes.map(String), []);
});

test("the check clock's timer does not throw when its instance went stale", async () => {
	const { createCheckClock } = await import("../../plugins/shared/check-clock.ts");
	let fired; const timers = { setTimeout: (f) => { fired = f; return 1; }, clearTimeout() {} };
	const clock = createCheckClock({ timers, now: () => 1000, send: () => { throw new Error(STALE); } });
	const ONE_OPEN_WAIT = { open: () => 1, cover: () => ["a wait"] };
	clock.source("x", ONE_OPEN_WAIT);
	assert.equal(typeof fired, "function");
	assert.doesNotThrow(() => fired());
});

// Callbacks a plugin arms itself (timer, watcher, promise) that touch pi or ctx go through shared/stale.ts.
test("plugin callbacks that outlive a reload are wrapped with the shared helper", async () => {
	const { readFileSync } = await import("node:fs");
	const src = p => readFileSync(new URL(`../../plugins/${p}`, import.meta.url), "utf8");
	for (const [file, pattern] of [
		["subagents/index.ts", /fn: quietly\(draw\)/],
		["terminal-support/index.ts", /fn: quietly\(report, pi\)/],
		["resume/index.ts", /setTimeout\(quietly\(\(\) => pi\.sendMessage/],
		["remote/index.ts", /void quietAsync\(push\)/],
		["job/index.ts", /quiet\(\(\) => \{\n\t\tpi\.events\.emit\(BACKGROUND_CHANGED/],
	]) assert.match(src(file), pattern, file);
});
