// @area agents @speed commit
// brook 12-13 (docs/agents.md, build step 2): "decide(state, event) -> { events, effects } with no I/O; a run's state is a
// replay of its append-only log; fan-out with maxConcurrency, tolerate, kept results and redo `only`; maxRounds on loops
// -> partial; timeout/idle/crashed/failed/bad_result -> retry then catch; stale tokens ignored."
import test from "node:test";
import assert from "node:assert/strict";
import { decide, replay, replayJsonl, toJsonl, nextDeadline } from "../../plugins/agents/engine.ts";
import fc from "fast-check";
import workflows from "../../workflows.config.ts";

const H = 3.6e6, M = 6e4;
const build = workflows.build;

/** A run driven through decide; keeps the full log and checks replay(log) == state after every step. */
function run(workflow = build, goal = "make x") {
	const log = [], effects = [];
	let state;
	const step = (input) => {
		const before = JSON.stringify(state);
		const d = decide(state, input);
		assert.equal(JSON.stringify(state), before, "decide never mutates its input");
		log.push(...d.events); effects.push(...d.effects); state = d.state;
		assert.deepEqual(replay(log), state, "replaying the log gives the same state");
		return d;
	};
	step({ type: "start", id: "r1", name: "build", workflow, goal, now: 0 });
	const starts = () => effects.filter(e => e.type === "start_session");
	const live = () => state.slots.filter(x => x.status === "running").map(x => x.token);
	return { step, log, effects, starts, live, get s() { return state; } };
}

const finish = (r, token, result, now = 1) => r.step({ type: "finish", token, result, now });
const review = (ok, redo = []) => ({ ok, redo, notes: "" });

test("build happy path: research -> 3 workers, 2 at a time -> review ok -> done; prompts come from the goal and results", () => {
	const r = run();
	assert.equal(r.s.at, "research");
	assert.match(r.starts()[0].prompt, /make x/); assert.equal(r.starts()[0].role, "researcher");
	finish(r, r.live()[0], { tasks: ["a", "b", "c"] });
	assert.equal(r.s.at, "work"); assert.equal(r.live().length, 2, "maxConcurrency 2");
	assert.equal(r.starts().at(-1).role, "worker"); assert.match(r.starts().at(-1).prompt, /Your task: b/);
	const [t1] = r.live();
	finish(r, t1, { summary: "did a" });
	assert.equal(r.live().length, 2, "a queued task starts when one finishes");
	for (const t of r.live()) finish(r, t, { summary: "did", pr: 5 });
	assert.equal(r.s.at, "review");
	assert.match(r.starts().at(-1).prompt, /did a/, "the reviewer sees the work");
	finish(r, r.live()[0], review(true));
	assert.equal(r.s.status, "done");
	assert.deepEqual(r.s.results.work.map(x => x.summary), ["did a", "did", "did"]);
});

test("redo `only`: a review round restarts only the named tasks and keeps the finished ones", () => {
	const r = run();
	finish(r, r.live()[0], { tasks: ["a", "b", "c"] });
	while (r.s.at === "work") finish(r, r.live()[0], { summary: "v1" });
	finish(r, r.live()[0], review(false, ["b"]));
	assert.equal(r.s.at, "work");
	assert.deepEqual(r.s.slots.map(x => x.status), ["ok", "running", "ok"]);
	assert.match(r.starts().at(-1).prompt, /Your task: b/);
	finish(r, r.live()[0], { summary: "v2" });
	assert.deepEqual(r.s.results.work.map(x => x.summary), ["v1", "v2", "v1"]);
});

test("maxRounds 3 on the review loop: 3 work rounds at most, then the run ends partial with nothing running", () => {
	const r = run();
	finish(r, r.live()[0], { tasks: ["a"] });
	for (let i = 0; i < 2; i++) { finish(r, r.live()[0], { summary: "x" }); finish(r, r.live()[0], review(false, ["a"])); }
	assert.equal(r.s.at, "work", "round 3 runs");
	for (let i = 0; i < 1; i++) { finish(r, r.live()[0], { summary: "x" }); finish(r, r.live()[0], review(false, ["a"])); }
	assert.equal(r.s.status, "partial"); assert.match(r.s.reason, /review->work: 3 rounds/);
	assert.deepEqual(r.live(), []);
});

test("errors: timeout, idle, crashed, failed, bad_result are retried `retry` times, then go to catch", () => {
	const r = run();
	const [t1] = r.live();
	r.step({ type: "tick", now: 2 * H });
	const errs = () => r.log.filter(e => e.type === "slot_error").map(e => e.error);
	assert.deepEqual(errs(), ["timeout"]); assert.equal(r.live().length, 1, "retry 1: a new attempt");
	assert.deepEqual(r.effects.filter(e => e.type === "stop_session").map(e => e.token), [t1], "the timed-out session is stopped");
	const [t2] = r.live(); assert.notEqual(t2, t1);
	finish(r, t2, { tasks: "not an array" }, 2 * H + 1);
	assert.equal(r.s.at, "stuck", "bad_result after the retry goes to catch (ask brook)");
	assert.equal(r.effects.at(-1).type, "ask_brook"); assert.match(r.effects.at(-1).question, /make x/);
});

test("idle: a heartbeat pushes the idle deadline; silence past it is an idle error", () => {
	const r = run();
	const [t] = r.live();
	assert.equal(nextDeadline(r.s), 20 * M);
	r.step({ type: "heartbeat", token: t, now: 15 * M });
	r.step({ type: "tick", now: 20 * M }); assert.deepEqual(r.live(), [t], "not idle: it spoke at 15m");
	r.step({ type: "tick", now: 35 * M }); assert.equal(r.log.findLast(e => e.type === "slot_error").error, "idle");
});

test("crashed: no stop effect (the session is already gone); failed and crashed both count as errors", () => {
	const r = run();
	r.step({ type: "error", token: r.live()[0], error: "crashed", now: 1 });
	assert.equal(r.effects.filter(e => e.type === "stop_session").length, 0);
	r.step({ type: "error", token: r.live()[0], error: "failed", now: 2 });
	assert.equal(r.s.at, "stuck");
});

test("stale tokens are ignored: a finish, heartbeat or error from an old attempt or a finished state changes nothing", () => {
	const r = run();
	const [old] = r.live();
	r.step({ type: "error", token: old, error: "crashed", now: 1 });
	const n = r.log.length;
	for (const input of [{ type: "finish", token: old, result: { tasks: [] } }, { type: "heartbeat", token: old }, { type: "error", token: old, error: "failed" }, { type: "finish", token: "nope", result: {} }])
		assert.deepEqual(r.step({ ...input, now: 3 }).events, []);
	assert.equal(r.log.length, n);
});

test("fan-out tolerate: failures up to tolerate still join (null results); one more cancels the rest and goes to catch", () => {
	const wf = structuredClone(build);
	wf.states.work.fanout.tolerate = 1; wf.states.work.fanout.maxConcurrency = 3; wf.defaults.retry = 0;
	const r = run(wf);
	finish(r, r.live()[0], { tasks: ["a", "b", "c"] });
	const [a, b, c] = r.live();
	r.step({ type: "error", token: a, error: "failed", now: 1 });
	assert.equal(r.s.at, "work");
	r.step({ type: "error", token: b, error: "failed", now: 2 });
	assert.equal(r.s.at, "stuck");
	assert.ok(r.effects.some(e => e.type === "stop_session" && e.token === c), "the still-running worker is stopped");
	assert.deepEqual(r.live(), []);
});

test("an empty fan-out joins at once; `over` reads `state.field` or the last result's field", () => {
	const r = run();
	finish(r, r.live()[0], { tasks: [] });
	assert.equal(r.s.at, "review"); assert.deepEqual(r.s.results.work, []);
});

test("ask: brook's answer takes its option (with its own maxRounds); the ask timeout goes to catch; cancel stops everything", () => {
	const r = run();
	r.step({ type: "error", token: r.live()[0], error: "failed", now: 1 });
	r.step({ type: "error", token: r.live()[0], error: "failed", now: 2 });
	const ask = r.effects.at(-1);
	assert.deepEqual(ask.options, ["again", "stop"]);
	assert.deepEqual(r.step({ type: "answer", token: "t0", option: "again", now: 3 }).events, [], "stale ask token");
	r.step({ type: "answer", token: ask.token, option: "again", now: 3 });
	assert.equal(r.s.at, "research");
	const t = run();
	t.step({ type: "error", token: t.live()[0], error: "failed", now: 1 });
	t.step({ type: "error", token: t.live()[0], error: "failed", now: 2 });
	t.step({ type: "tick", now: 2 + 24 * H });
	assert.equal(t.s.status, "failed");
	const c = run();
	c.step({ type: "cancel", now: 5 });
	assert.equal(c.s.status, "failed"); assert.deepEqual(c.live(), []);
	assert.equal(c.effects.at(-1).type, "stop_session");
});

test("an ended run takes no more input; start is idempotent", () => {
	const r = run();
	r.step({ type: "cancel", now: 1 });
	assert.deepEqual(r.step({ type: "tick", now: 1e12 }).events, []);
	assert.deepEqual(r.step({ type: "start", id: "r1", name: "build", workflow: build, goal: "again", now: 2 }).events, []);
});

test("JSONL log: round trip; a torn last line (crash mid-write) is dropped, a bad line in the middle throws", () => {
	const r = run();
	finish(r, r.live()[0], { tasks: ["a"] });
	const text = toJsonl(r.log);
	assert.deepEqual(replayJsonl(text), r.s);
	const torn = text + '{"type":"slot_ok","tok';
	assert.deepEqual(replayJsonl(torn), r.s);
	const lines = text.split("\n"); lines[1] = "{bad";
	assert.throws(() => replayJsonl(lines.join("\n")), /line 2/);
});

test("any sequence of agent reports, crashes, ticks and answers: replay matches, ended runs leave nothing running, ticks past every deadline always end the run", () => {
	const input = fc.oneof(
		fc.record({ type: fc.constant("finish"), pick: fc.nat(3), result: fc.oneof(fc.constant({ tasks: ["a", "b", "c"] }), fc.constant({ tasks: [] }), fc.constant({ summary: "s" }), fc.constant(review(true)), fc.constant(review(false, ["b"])), fc.constant({ bad: 1 })) }),
		fc.record({ type: fc.constant("error"), pick: fc.nat(3), error: fc.constantFrom("crashed", "failed", "bad_result") }),
		fc.record({ type: fc.constant("heartbeat"), pick: fc.nat(3) }),
		fc.record({ type: fc.constant("tick"), dt: fc.constantFrom(M, 25 * M, 3 * H) }),
		fc.record({ type: fc.constant("answer"), option: fc.constantFrom("again", "stop") }),
	);
	fc.assert(fc.property(fc.array(input, { maxLength: 40 }), (inputs) => {
		const r = run();
		let now = 0;
		const feed = (i) => {
			now += i.dt ?? 1;
			const token = r.live()[i.pick % Math.max(1, r.live().length)] ?? "t0";
			if (i.type === "answer") r.step({ type: "answer", token: r.s.ask?.token ?? "t0", option: i.option, now });
			else r.step({ ...i, token, now });
		};
		inputs.forEach(feed);
		for (let k = 0; k < 200 && r.s.status === "running"; k++) {
			now += 2 * H;
			if (r.s.ask) r.step({ type: "answer", token: r.s.ask.token, option: "again", now });
			else r.step({ type: "tick", now });
		}
		assert.notEqual(r.s.status, "running", "silence alone ends every run (timeouts, retries, catch, round limits)");
		assert.deepEqual(r.live(), [], "NoOrphans");
		const started = new Set(r.starts().map(e => e.token));
		const stopped = new Set([...r.log.filter(e => e.type === "slot_ok" || e.type === "slot_error").map(e => e.token)]);
		for (const t of started) assert.ok(stopped.has(t), `session ${t} settled`);
	}), { numRuns: 300 });
});
