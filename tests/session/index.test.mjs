// @area tools @speed commit
// brook 12-17: "`session` tool. Actions: start (name, cwd, role: plain | meta | desk, brief) and list. Start runs a real
// Pi session the way tools did by hand (tmux, PHI_AGENT=<role>, pi --name <name>, the brief as the first prompt); the
// board name is the given name. Parent: the starter; desk has none; a meta goes under the desk. A duplicate name is
// refused." And: "sessions started with `session start`, each open until that session reports done (its next message
// starting with "done:") or stops. Each check lists every open one." Also: "`job` ... next to Pi's native bash (never
// override or wrap `bash`)"; setting the next check moves to the check clock itself.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PI_CODING_AGENT_DIR ??= await mkdtemp(join(tmpdir(), "phi-session-agent-"));
import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { registerServices } from "../../plugins/remote/session/services.ts";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";
import registerJob from "../../plugins/job/index.ts";
import registerSession from "../../plugins/session/index.ts";
import { backgroundState } from "../../plugins/shared/background-state.ts";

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

async function harness({ desk, live = [] } = {}) {
	const tools = new Map(), handlers = new Map(), messages = [], entries = [], spawns = [];
	const timers = fakeTimers(); let now = 0;
	const sm = SessionManager.inMemory();
	const pi = {
		events: createEventBus(),
		registerTool: (t) => tools.set(t.name, t), registerMessageRenderer() {}, registerCommand() {},
		on: (n, h) => handlers.set(n, [...(handlers.get(n) ?? []), h]),
		sendMessage: (m, o) => messages.push({ m, o }),
		appendEntry: (customType, data) => { entries.push({ customType, data }); sm.appendCustomEntry(customType, data); },
	};
	const board = [...live], reads = { board: 0 };
	registerServices(pi, [process.cwd()]);
	registerJob(pi, timers, () => now);
	registerSession(pi, { run: async args => { spawns.push({ args }); }, board: () => { reads.board++; return board; }, desk: () => desk, now: () => now });
	const ctx = { cwd: "/tmp", mode: "tui", hasUI: false, sessionManager: sm, ui: { notify() {}, setStatus() {} } };
	for (const h of handlers.get("session_start")) await h({}, ctx);
	const call = (name, args) => { const t = tools.get(name); return t.execute("t", validateToolArguments(t, { type: "toolCall", id: "t", name, arguments: args }), undefined, undefined, ctx); };
	const emit = (ev, e) => Promise.all((handlers.get(ev) ?? []).map((h) => h(e, ctx)));
	return { pi, reads, tools, call, emit, spawns, board, timers, messages, entries, sm, me: sm.getSessionId(), setNow: (t) => { now = t; } };
}
const env = (args) => Object.fromEntries(args.flatMap((a, i) => args[i - 1] === "-e" ? [a.split(/=(.*)/s).slice(0, 2)] : []));

test("Pi's bash stays Pi's own: job and session register no bash tool; job is start/output/stop", async () => {
	const h = await harness();
	assert.ok(!h.tools.has("bash") && !h.tools.has("background"));
	assert.deepEqual([...h.tools.keys()].sort(), ["check", "job", "session"]);
	assert.deepEqual(h.tools.get("job").parameters.properties.action.enum, ["start", "output", "stop"]);
});

for (const [role, parent] of [["plain", "starter"], ["meta", "desk-id"], ["desk", ""]]) {
	test(`session start (${role}): tmux, --name, the brief, PHI_AGENT and the right parent`, async () => {
		const h = await harness({ desk: "desk-id" });
		const r = await h.call("session", { action: "start", name: "news-infra", cwd: "/tmp", role, brief: "do the thing" });
		assert.match(text(r), /Started news-infra/);
		assert.ok(text(r).includes(`tmux ${tmuxServer().join(" ")} attach -t =news-infra`), "the attach hint names the hub's socket");
		const [{ args }] = h.spawns;
		// brook 12-18: one tmux server for every pi Phi starts, owned by the hub (phi#87: socket phi-hub), so quitting a terminal app kills none of them.
		assert.deepEqual(args.slice(0, 8), [...tmuxServer(), "-f", "/dev/null", "new-session", "-d", "-s", "news-infra"]);
		assert.equal(args.at(-1).includes("--name 'news-infra'"), true);
		assert.match(args.at(-1), /'do the thing'$/);
		assert.equal(args[args.indexOf("-c") + 1], "/tmp");
		const e = env(args);
		assert.equal(e.PHI_AGENT, role === "plain" ? undefined : role);
		assert.equal(e.PI_SESSION_ID, parent === "starter" ? h.me : parent);
		h.board.push({ name: "news-infra" });
		assert.match(text(await h.call("session", { action: "list" })), /news-infra \(.*\): live/);
	});
}

test("a live name is refused", async () => {
	const h = await harness({ live: [{ name: "taken" }] });
	await assert.rejects(h.call("session", { action: "start", name: "taken", cwd: "/tmp", brief: "x" }), /already named taken/);
	assert.equal(h.spawns.length, 0);
});

test("a started session joins the check clock and leaves it on its done: message; check sets the next check", async () => {
	const h = await harness();
	await h.call("session", { action: "start", name: "w1", cwd: "/tmp", brief: "x" });
	h.board.push({ name: "w1" });
	const firstCheck = 30 * 60_000;
	assert.deepEqual(h.timers.delays, [firstCheck]);
	h.setNow(firstCheck); h.timers.fire();
	const check = h.messages.at(-1).m.content;
	assert.match(check, /Session w1 \(plain, \/tmp\)/);
	assert.match(check, /Check each one as its lead would/);
	await h.call("check", { minutes: 7 });
	assert.deepEqual(h.timers.delays, [7 * 60_000]);
	await h.emit("message_end", { message: { role: "custom", customType: "phi-chat", details: { from: "w1", text: "fyi: halfway" } } });
	assert.deepEqual(h.timers.delays, [7 * 60_000], "not done yet");
	await h.emit("message_end", { message: { role: "custom", customType: "phi-chat", details: { from: "w1", text: "done: shipped" } } });
	h.setNow(40 * 60_000);
	await h.call("job", { action: "output" });
	assert.match(text(await h.call("session", { action: "list" })), /w1 .*: done/);
	await assert.rejects(h.call("check", { minutes: 5 }), /Nothing open/);
});

test("a started session that leaves the board stops being open", async () => {
	const h = await harness();
	await h.call("session", { action: "start", name: "w2", cwd: "/tmp", brief: "x" });
	h.board.push({ name: "w2" });
	assert.match(text(await h.call("session", { action: "list" })), /live/);
	h.board.pop();
	assert.match(text(await h.call("session", { action: "list" })), /stopped/);
	await assert.rejects(h.call("check", { minutes: 5 }), /Nothing open/);
});

// 2026-12-25: the footer and the tab title ask for the background state at every repaint and once a second. Each question read every
// session file on the chat board (1356), in every Pi, also with nothing tracked.
test("asking for the background state never reads the board; a tracked session that left is still closed at the due check", async () => {
	const h = await harness(), ask = () => { for (let i = 0; i < 100; i++) backgroundState(h.pi); };
	assert.equal(h.reads.board, 0, "nothing tracked: not read at the start either");
	ask();
	assert.equal(h.reads.board, 0, "nothing tracked");
	await h.call("session", { action: "start", name: "w3", cwd: "/tmp", brief: "x" });
	h.board.push({ name: "w3" });
	await h.call("session", { action: "list" });
	const before = h.reads.board;
	ask();
	assert.equal(h.reads.board, before, "one tracked");
	h.board.pop(); h.setNow(30 * 60_000);
	const sent = h.messages.length;
	h.timers.fire();
	assert.equal(h.messages.length, sent, "no check about a session that is gone");
	await assert.rejects(h.call("check", { minutes: 5 }), /Nothing open/);
});

// brook 12-17 (folder rule): "a sub-session's folder sits inside its lead's folder"; `session start` refuses a cwd
// outside the parent's, with agent-config (lead tools) and kestrel (lead ml) as the named exceptions, and the error says which
// folder would fit.
test("folder rule: a session's cwd sits inside its lead's; agent-config and kestrel are the only exceptions", async () => {
	const { folderProblem } = await import("../../plugins/session/index.ts");
	const home = "/Users/b";
	const tools = { name: "tools", cwd: "/Users/b/workspace/tools" }, ml = { name: "ml", cwd: "/Users/b/workspace/mlkit" };
	assert.equal(folderProblem("/Users/b/workspace/tools/phi", tools, "phi", home), undefined);
	assert.equal(folderProblem("/Users/b/workspace/tools", tools, "x", home), undefined, "the same folder counts");
	assert.equal(folderProblem("~/workspace/tools/phi", tools, "phi", home), undefined);
	assert.match(folderProblem("/Users/b/workspace/toolsy", tools, "y", home), /outside tools's folder.*Use \/Users\/b\/workspace\/tools\/y/);
	// Exceptions come from config knobs.session.folderExceptions; none by default.
	const ex = [{ cwd: "~/workspace/agent-config", lead: "tools" }, { cwd: "~/workspace/mango/kestrel", lead: "ml" }];
	assert.ok(folderProblem("/Users/b/workspace/agent-config", tools, "agent-config", home), "no exception by default");
	assert.equal(folderProblem("/Users/b/workspace/agent-config", tools, "agent-config", home, ex), undefined, "agent-config under tools");
	assert.equal(folderProblem("/Users/b/workspace/mango/kestrel", ml, "kestrel", home, ex), undefined, "kestrel under ml");
	assert.ok(folderProblem("/Users/b/workspace/agent-config", ml, "agent-config", home, ex), "an exception holds only for its own lead");
	assert.ok(folderProblem("/Users/b/workspace/mango/other", ml, "other", home, ex));
	assert.equal(folderProblem("/anywhere", undefined, "desk", home), undefined, "a desk has no lead");
});

// 2026-12-25: Pi reports its own folder with links resolved (/tmp/x is /private/tmp/x on a Mac), and the folder typed was refused.
test("folder rule: a folder reached through a link counts as the folder it is", async t => {
	const { folderProblem } = await import("../../plugins/session/index.ts");
	const dir = await realpath(await mkdtemp(join(tmpdir(), "phi-folder-"))); t.after(() => rm(dir, { recursive: true, force: true }));
	await mkdir(join(dir, "real/kid"), { recursive: true }); await mkdir(join(dir, "other")); await symlink(join(dir, "real"), join(dir, "link")); await symlink(join(dir, "other"), join(dir, "real/out"));
	const lead = { name: "lead", cwd: join(dir, "real") }, linked = { name: "lead", cwd: join(dir, "link") };
	assert.equal(folderProblem(join(dir, "link/kid"), lead, "kid"), undefined, "the new folder is typed through the link");
	assert.equal(folderProblem(join(dir, "real/kid"), linked, "kid"), undefined, "the lead's folder is the link");
	assert.equal(folderProblem(join(dir, "link/new/deep"), lead, "new"), undefined, "a folder that is not there yet");
	assert.equal(folderProblem(join(dir, "real/out"), lead, "out"), undefined, "a link inside the lead's folder stays allowed");
	assert.match(folderProblem(join(dir, "other"), linked, "other"), /outside lead's folder/);
});

test("session start refuses a cwd outside the starter's folder (a meta's lead is the desk) and starts nothing", async () => {
	const h = await harness({ desk: "desk-id", live: [{ name: "desk", session: "desk-id", cwd: "/srv/desk" }] });
	await assert.rejects(h.call("session", { action: "start", name: "far", cwd: "/elsewhere", brief: "x" }), /outside .*folder/);
	await assert.rejects(h.call("session", { action: "start", name: "m", cwd: "/tmp/m", role: "meta", brief: "x" }), /outside desk's folder \/srv\/desk/);
	assert.equal(h.spawns.length, 0);
	await h.call("session", { action: "start", name: "m2", cwd: "/srv/desk/m2", role: "meta", brief: "x" });
	await h.call("session", { action: "start", name: "d", cwd: "/anywhere", role: "desk", brief: "x" });
	assert.equal(h.spawns.length, 2);
});
