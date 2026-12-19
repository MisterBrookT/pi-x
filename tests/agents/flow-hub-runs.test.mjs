// @area agents @speed pr
// brook 12-14 (docs/agents.md, build steps 3-4): "The hub runs subagents: a run store replayed with engine.replay, the
// engine's effects carried out by the hub (start_session through launchPi in a tmux the hub owns, PHI_AGENT, PHI_RUN, parent
// = the starting session), finish/heartbeat routes, deadlines, at most 2 subagents at once (the rest queue). On hub start,
// replay open runs and reattach to live sessions by id, never restart a finished state. A session's reload/restart/exit
// kills none of its subagents."
// The hub runs in its own process (fixtures/hub.mjs) so a test can kill it; subagents are a fake pi (fixtures/pi) started
// by the real launchPi in the test's own tmux server.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

const here = new URL(".", import.meta.url).pathname;
const hasTmux = (() => { try { execFileSync("tmux", ["-V"]); return true; } catch { return false; } })();
const skip = hasTmux ? false : "needs tmux";
const token = "t".repeat(40);

function world(t) {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "phi-agents-hub-"))), fake = join(home, "fake"), cwd = join(home, "repo"), socket = `phi-agents-test-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
	execFileSync("mkdir", ["-p", fake, cwd]);
	const env = { ...process.env, PHI_HOME: home, PATH: `${join(here, "fixtures")}:${process.env.PATH}`, FAKE_PI_DIR: fake, FAKE_HUB_TOKEN: token, PI_SESSION_ID: "" };
	let hub, port = 0;
	const w = {
		home, fake, cwd, socket,
		async start() {
			hub = spawn(process.execPath, [join(here, "fixtures/hub.mjs"), String(port), token, socket, join(here, "fixtures/workflows.mjs")], { env, stdio: ["ignore", "pipe", "inherit"] });
			let out = "";
			hub.stdout.on("data", d => { out += d; });
			while (!/port (\d+)/.test(out)) await once(hub.stdout, "data");
			port = Number(/port (\d+)/.exec(out)[1]);
		},
		kill() { hub.kill("SIGKILL"); },
		api: (method, path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() })),
		/** Fake pi records: every session the hub started, in start order. */
		started: () => readdirSync(fake).filter(f => f.endsWith(".json")).map(f => JSON.parse(readFileSync(join(fake, f), "utf8"))).sort((a, b) => a.pid - b.pid),
		tmux: () => { try { return execFileSync("tmux", ["-L", socket, "list-sessions", "-F", "#{session_name}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean).sort(); } catch { return []; } },
		go: (run, tok, what) => writeFileSync(join(fake, `${run}-${tok}.go`), JSON.stringify(what)),
		done: (run, tok) => { const f = join(fake, `${run}-${tok}.done`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : undefined; },
		run: async id => (await w.api("GET", `/api/agents/runs/${id}`)).body,
		log: id => readFileSync(join(home, "runs", `${id}.jsonl`), "utf8").trim().split("\n").map(l => JSON.parse(l)),
		get port() { return port; },
	};
	t.after(() => { try { hub?.kill("SIGKILL"); } catch {} try { execFileSync("tmux", ["-L", socket, "kill-server"], { stdio: "ignore" }); } catch {} try { rmSync(join(process.env.TMUX_TMPDIR || "/tmp", `tmux-${process.getuid()}`, socket), { force: true }); } catch {} }); // kill-server leaves the socket file (phi 12-19)
	return w;
}

async function until(f, what, ms = 15000) {
	const end = Date.now() + ms;
	for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await new Promise(r => setTimeout(r, 100)); }
}
const live = r => r.slots.filter(x => x.status === "running");
const startedFor = (w, run, tok) => until(() => w.started().find(s => s.run.endsWith(`:${tok}`) && s.run.startsWith(run)), `session for ${tok}`);

test("build end to end: launchPi in the hub's tmux with role, run and parent; a bad result is sent back; 2 at once; review ok -> done", { skip }, async (t) => {
	const w = world(t); await w.start();
	const r0 = await w.api("POST", "/api/agents/runs", { workflow: "build", goal: "make x", parent: "parent-1", cwd: w.cwd });
	assert.equal(r0.status, 200); const id = r0.body.id;
	assert.equal(r0.body.at, "research");
	const s1 = await startedFor(w, id, "t1");
	assert.equal(s1.role, "researcher"); assert.equal(s1.run, `${id}:research:t1`); assert.equal(s1.parent, "parent-1", "nests under the starting session");
	assert.equal(s1.cwd, w.cwd); assert.match(s1.prompt, /make x/); assert.match(s1.prompt, /call the `finish` tool/);
	assert.match(s1.name, /build: research t1/);
	assert.deepEqual(w.tmux(), [`${id}-t1`], "one plain pi in the hub's own tmux");

	w.go(id, "t1", { result: { tasks: "not a list" } });
	const bad = await until(() => w.done(id, "t1"), "rejected finish");
	assert.equal(bad.status, 422, "a result off the schema is sent back for a correction"); assert.match(bad.body.error, /tasks/);
	assert.equal((await w.run(id)).at, "research");
	w.go(id, "t1", { result: { tasks: ["a", "b", "c"] } });
	await until(async () => (await w.run(id)).at === "work", "work");
	await until(async () => live(await w.run(id)).length === 2 && w.started().length === 3, "2 workers");
	assert.deepEqual(w.started().slice(1).map(s => s.role), ["worker", "worker"]);

	// A second run's first session waits: 2 subagents at most on this Mac, across runs.
	const b = (await w.api("POST", "/api/agents/runs", { workflow: "quick", goal: "other", cwd: w.cwd })).body;
	await new Promise(r => setTimeout(r, 600));
	assert.equal(w.started().filter(s => s.run.startsWith(b.id)).length, 0, "queued behind the cap");
	assert.equal((await w.run(b.id)).slots[0].session, undefined);

	// Each freed place goes to the next in line, oldest first: the other run (queued while both workers ran), then task c
	// (the engine asks for it only when a worker of its fan-out finishes).
	const [wa, wb] = w.started().slice(1);
	w.go(id, wa.run.split(":")[2], { result: { summary: "did a" } });
	await until(() => w.started().length === 4, "the other run's worker starts");
	assert.equal(w.started()[3].run, `${b.id}:do:t1`);
	w.go(id, wb.run.split(":")[2], { result: { summary: "did b" } });
	await until(() => w.started().length === 5, "task c starts");
	assert.match(w.started()[4].prompt, /Your task: c/);
	for (const s of w.started().slice(3)) w.go(s.run.split(":")[0], s.run.split(":")[2], { result: { summary: "did" } });
	await until(async () => (await w.run(id)).at === "review", "review", 20000);
	const rev = await until(() => w.started().find(s => s.role === "reviewer"), "reviewer");
	assert.match(rev.prompt, /did a/);
	w.go(id, rev.run.split(":")[2], { result: { ok: true, redo: [], notes: "fine" } });
	await until(async () => (await w.run(id)).status === "done", "done");
	await until(() => w.tmux().length === 0, "every session closed");
	const log = w.log(id);
	assert.deepEqual(log[0], { hub: "run", cwd: w.cwd, by: "command", parent: "parent-1" });
	assert.equal(log.at(-1).type, "ended"); assert.equal(log.at(-1).status, "done");
	assert.equal((await w.run(b.id)).status, "done");
});

test("hub restart mid-run: the run continues, sessions reattach by id, a finished state never starts again; a worker gone while the hub was down is retried", { skip }, async (t) => {
	const w = world(t); await w.start();
	const id = (await w.api("POST", "/api/agents/runs", { workflow: "build", goal: "survive", cwd: w.cwd })).body.id;
	await startedFor(w, id, "t1");
	w.go(id, "t1", { result: { tasks: ["a", "b"] } });
	await until(() => w.started().length === 3, "2 workers");
	const [, a, b] = w.started();
	await until(() => w.tmux().length === 2, "the researcher's session closed");
	w.kill(); // SIGKILL: no clean shutdown
	await new Promise(r => setTimeout(r, 300));
	assert.equal(w.tmux().length, 2, "the hub dying kills no subagent");
	w.go(id, a.run.split(":")[2], { exit: true }); // this worker dies while the hub is down
	await until(() => w.tmux().length === 1, "worker a gone");
	await w.start();
	const back = await w.run(id);
	assert.equal(back.status, "running"); assert.equal(back.at, "work");
	await until(async () => (await w.run(id)).slots.some(x => x.attempt === 2), "a's crash seen after the restart -> retry");
	await until(() => w.started().length === 4, "a's retry started");
	assert.equal(w.started().filter(s => s.role === "researcher").length, 1, "research (finished) never starts again");
	assert.equal(w.started().filter(s => s.run === b.run).length, 1, "b was reattached, not restarted");
	w.go(id, b.run.split(":")[2], { result: { summary: "b" } });
	const a2 = w.started()[3];
	w.go(id, a2.run.split(":")[2], { result: { summary: "a again" } });
	await until(async () => (await w.run(id)).at === "review", "review");
	const rev = await until(() => w.started().find(s => s.role === "reviewer"), "reviewer");
	w.go(id, rev.run.split(":")[2], { result: { ok: true, redo: [], notes: "" } });
	await until(async () => (await w.run(id)).status === "done", "done");
	assert.deepEqual((await w.run(id)).results.work.map(x => x.summary), ["a again", "b"]);
});

test("a worker killed twice: retried once, then catch -> stuck asks brook; the answer `stop` ends the run failed with nothing running", { skip }, async (t) => {
	const w = world(t); await w.start();
	const id = (await w.api("POST", "/api/agents/runs", { workflow: "build", goal: "flaky", cwd: w.cwd })).body.id;
	await startedFor(w, id, "t1");
	execFileSync("tmux", ["-L", w.socket, "kill-session", "-t", `${id}-t1`]);
	await until(() => w.started().length === 2, "retry");
	const second = w.started()[1];
	assert.equal(second.state, "research");
	execFileSync("tmux", ["-L", w.socket, "kill-session", "-t", `${id}-${second.run.split(":")[2]}`]);
	const asking = await until(async () => { const r = await w.run(id); return r.at === "stuck" && r.ask && r; }, "stuck");
	assert.deepEqual(asking.ask.options, ["again", "stop"]);
	assert.equal((await w.api("POST", `/api/agents/runs/${id}/answer`, { option: "nope" })).status, 400);
	const r = await w.api("POST", `/api/agents/runs/${id}/answer`, { option: "stop" });
	assert.equal(r.status, 200); assert.equal(r.body.status, "failed");
	assert.deepEqual(w.tmux(), []);
	const errors = w.log(id).filter(e => e.type === "slot_error").map(e => e.error);
	assert.deepEqual(errors, ["crashed", "crashed"]);
});

test("cancel stops every session of the run; a finish with an old token is ignored", { skip }, async (t) => {
	const w = world(t); await w.start();
	const id = (await w.api("POST", "/api/agents/runs", { workflow: "build", goal: "stop me", cwd: w.cwd })).body.id;
	await startedFor(w, id, "t1");
	const c = await w.api("POST", `/api/agents/runs/${id}/cancel`, { reason: "brook said stop" });
	assert.equal(c.body.status, "failed"); assert.equal(c.body.reason, "brook said stop");
	await until(() => w.tmux().length === 0, "stopped");
	const late = await w.api("POST", `/api/agents/runs/${id}/finish`, { token: "t1", result: { tasks: [] } });
	assert.equal(late.status, 409); assert.equal(late.body.ignored, true);
});

test("/run in a real Pi session makes it the parent; that session exiting kills nothing and the run still ends", { skip }, async (t) => {
	const w = world(t); await w.start();
	const { piSession, say } = await import("../helpers/pi-session.mjs");
	const registerAgents = (await import("../../plugins/agents/index.ts")).default;
	const { hubClient } = await import("../../plugins/agents/run.ts");
	const agents = (await import("../../agents.config.ts")).default;
	const parent = await piSession(t, () => say("ok"), { tools: [], extensions: [pi => registerAgents(pi, async () => agents, { hub: hubClient({ port: w.port, token }), on: () => true })] });
	await parent.session.prompt(`/run build "exit-proof"`);
	const id = await until(async () => (await w.api("GET", "/api/agents/runs")).body[0]?.id, "the run");
	const s1 = await startedFor(w, id, "t1");
	assert.equal(s1.parent, parent.session.sessionManager.getSessionId(), "the starting session is the parent");
	assert.equal((await w.run(id)).parent, s1.parent);
	// The parent goes away: reload's shutdown, then the process's own end.
	await parent.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
	await parent.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
	parent.session.dispose();
	await new Promise(r => setTimeout(r, 500));
	assert.deepEqual(w.tmux(), [`${id}-t1`], "the subagent lives on");
	assert.equal((await w.run(id)).status, "running");
	w.go(id, "t1", { result: { tasks: [] } }); // no tasks: work joins at once, then review
	const rev = await until(() => w.started().find(s => s.role === "reviewer"), "reviewer");
	w.go(id, rev.run.split(":")[2], { result: { ok: true, redo: [], notes: "" } });
	await until(async () => (await w.run(id)).status === "done", "done");
});
