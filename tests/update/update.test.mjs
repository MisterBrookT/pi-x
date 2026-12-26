// @area tools @speed commit
// Rules (tools and phi, 2026-12-25): a session records the version it runs from; it moves by itself 15 s after the link moved, and
// never when phi asked for a reload within the last 2 min. "idle" waits until nothing runs, "now" stops a turn and continues it,
// "off" never moves. An open question holds every mode; a draft comes back; running jobs and helpers are never restarted away.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import update from "../../plugins/update/index.ts";
import { passSubagentOwner, takeSubagentOwner } from "../../plugins/shared/subagent-owner.ts";
import { sessionsOf } from "../../scripts/update.mjs";

const ASKED = Symbol.for("pi.reload-asked"), MIN = 60_000, flush = () => new Promise(r => setImmediate(r));
function setup(t, { root = "v1", mode = "tui", reload = "idle" } = {}) {
	t.mock.timers.enable({ apis: ["setInterval"] }); delete globalThis[ASKED]; delete process.env.PIX_UPDATE_TRIED; delete process.env.PIX_UPDATE_DRAFT;
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pix-self-"))), home = join(base, "pix"), file = join(base, "s.jsonl");
	for (const v of ["v1", "v2"]) mkdirSync(join(home, "releases", v), { recursive: true });
	writeFileSync(file, "");
	const link = v => { symlinkSync(join(home, "releases", v), join(home, "new")); renameSync(join(home, "new"), join(home, "live")); };
	link("v1");
	const s = { idle: true, pending: false, draft: "", running: 0, subagents: 0, reload }, restarts = [], reloads = [], aborts = [], clock = { now: 1e9 };
	const make = m => {
		const on = {}, ctx = { mode: m, hasUI: true, isIdle: () => s.idle, hasPendingMessages: () => s.pending, ui: { getEditorText: () => s.draft, setEditorText: v => { s.draft = v; }, notify() {} }, abort: () => { aborts.push(1); on.agent_end?.(); s.idle = true; }, waitForIdle: async () => {}, reload: async () => { reloads.push(1); }, sessionManager: { getSessionFile: () => file, getSessionId: () => "id" } };
		const pi = { on: (n, f) => { on[n] = f; }, getSessionName: () => "tools", registerCommand: (_n, c) => { on.command = c.handler; }, sendUserMessage: m => { void on.command(m.replace("/pix ", ""), ctx); }, events: { on() {}, emit: (_n, d) => { d.running += s.running; d.subagents = s.subagents; } } };
		update(pi, { home, root: root === "checkout" ? base : join(home, "releases", root), now: () => clock.now, mode: () => s.reload, restart: (_c, f) => restarts.push(f) });
		return { turn: () => { s.idle = false; on.agent_start?.(); }, start: () => on.session_start?.({}, ctx), agentEnd: () => on.agent_end?.(), stop: reason => on.session_shutdown?.({ reason }, ctx) };
	};
	const main = make(mode); main.start(); t.after(() => main.stop("quit"));
	const wait = ms => { for (let x = 0; x < ms; x += 1000) { clock.now += 1000; t.mock.timers.tick(1000); } };
	return { home, file, link, s, restarts, reloads, aborts, clock, make, main, wait, record: join(home, "run", `${process.pid}.json`) };
}

test("a free session moves once, 15 s after the link moved", t => {
	const x = setup(t); x.wait(5 * MIN); assert.deepEqual(x.restarts, []);
	x.link("v2"); x.wait(15_000); assert.deepEqual(x.restarts, [], "the link must be quiet for 15 s");
	x.wait(20_000); assert.deepEqual(x.restarts, [x.file]); x.wait(5 * MIN); assert.equal(x.restarts.length, 1);
});

test("now: a turn is stopped, marked to continue, and the draft comes back", async t => {
	const x = setup(t, { reload: "now" }), dir = process.env.PHI_RESUME_DIR = mkdtempSync(join(tmpdir(), "pix-resume-")); t.after(() => { delete process.env.PHI_RESUME_DIR; });
	x.main.turn(); x.s.draft = "half a thought"; x.link("v2"); x.wait(MIN); await flush();
	assert.equal(x.aborts.length, 1); assert.deepEqual(x.restarts, [x.file]); assert.ok(existsSync(join(dir, "id.json")), "the next start continues the turn");
	x.s.draft = ""; x.main.start(); assert.equal(x.s.draft, "half a thought"); assert.equal(process.env.PIX_UPDATE_DRAFT, undefined);
});

test("now: an open question, a waiting message and a compaction still hold it", async t => {
	const x = setup(t, { reload: "now" }); x.main.turn(); x.link("v2");
	globalThis.__phiOpenQuestions.set("q", { id: "q" }); x.wait(MIN); globalThis.__phiOpenQuestions.delete("q");
	x.s.pending = true; x.wait(MIN); x.s.pending = false; await flush(); assert.equal(x.aborts.length, 0);
	x.main.agentEnd(); x.s.idle = false; x.wait(MIN); await flush(); assert.equal(x.restarts.length, 0, "busy without a turn is a compaction");
	x.s.idle = true; x.wait(MIN); await flush(); assert.equal(x.restarts.length, 1); assert.equal(x.aborts.length, 0);
});

for (const kind of ["running", "subagents"]) test(`now: with ${kind} work it reloads in place, because a restart would end it`, async t => {
	const x = setup(t, { reload: "now" }); x.s[kind] = 1; x.link("v2"); x.wait(MIN); await flush();
	assert.equal(x.reloads.length, 1); assert.equal(x.restarts.length, 0);
});

test("off: it never moves by itself", t => { const x = setup(t, { reload: "off" }); x.link("v2"); x.wait(10 * MIN); assert.equal(x.restarts.length + x.reloads.length, 0); });

test("a restart passes the helpers' owner id on, only to the same process", () => {
	const KEY = Symbol.for("pi-subagents.completion-owner-id"), before = globalThis[KEY], env = {};
	try {
		globalThis[KEY] = "abc"; passSubagentOwner(env); assert.equal(env.PI_SUBAGENT_OWNER, `${process.pid}:abc`);
		delete globalThis[KEY]; takeSubagentOwner(env); assert.equal(globalThis[KEY], "abc"); assert.equal(env.PI_SUBAGENT_OWNER, undefined);
		delete globalThis[KEY]; const child = { PI_SUBAGENT_OWNER: `${process.pid + 1}:abc` }; takeSubagentOwner(child); assert.equal(globalThis[KEY], undefined); assert.deepEqual(child, {});
	} finally { if (before === undefined) delete globalThis[KEY]; else globalThis[KEY] = before; }
});

test("a turn, a waiting message, a draft, a job, a helper or an open question holds it", t => {
	const x = setup(t); x.link("v2");
	const open = globalThis.__phiOpenQuestions; assert.ok(open);
	for (const [k, busy, no] of [["idle", false, true], ["pending", true, false], ["draft", "half a thought", ""], ["running", 1, 0], ["subagents", 1, 0]]) {
		x.s[k] = busy; x.wait(5 * MIN); assert.deepEqual(x.restarts, [], k); x.s[k] = no;
	}
	open.set("q", { id: "q" }); x.wait(5 * MIN); assert.deepEqual(x.restarts, [], "question"); open.delete("q");
	x.wait(MIN); assert.equal(x.restarts.length, 1);
});

test("when phi has just asked for a reload it does not ask too, and looks again after 2 min", t => {
	const x = setup(t); x.link("v2"); x.wait(10_000); globalThis[ASKED] = x.clock.now;
	x.wait(1.5 * MIN); assert.deepEqual(x.restarts, []);
	x.wait(MIN); assert.equal(x.restarts.length, 1, "phi's reload never came"); assert.equal(globalThis[ASKED] > 1e9, true);
});

test("the record names the version; a helper in the same process leaves it, a restart keeps it, a quit removes it", t => {
	const x = setup(t); assert.deepEqual(sessionsOf(x.home), [{ pid: process.pid, root: join(x.home, "releases/v1"), name: "tools", loadedAt: x.clock.now }]);
	assert.match(JSON.parse(readFileSync(x.record, "utf8")).pi, /^\d+\.\d+\.\d+/, "the running Pi's version (health/old-versions.ts)");
	const before = readFileSync(x.record, "utf8"), helper = x.make("print"); helper.start(); helper.stop("quit"); assert.equal(readFileSync(x.record, "utf8"), before);
	x.main.stop("reload"); assert.ok(existsSync(x.record)); x.main.start(); x.main.stop("quit"); assert.ok(!existsSync(x.record));
});

test("a checkout takes no part; a print session is recorded but never moves", t => {
	const c = setup(t, { root: "checkout" }); assert.ok(!existsSync(c.record));
	t.mock.timers.reset();
	const p = setup(t, { mode: "print" }); assert.ok(existsSync(p.record)); p.link("v2"); p.wait(5 * MIN); assert.deepEqual(p.restarts, []);
});

test("a Pi pinned to one version comes back unchanged, so the same move is tried once; the next version again", t => {
	const x = setup(t); x.link("v2"); x.wait(3 * MIN); assert.equal(x.restarts.length, 1);
	x.main.stop("quit"); x.main.start(); x.wait(10 * MIN); assert.equal(x.restarts.length, 1, "no restart loop");
	mkdirSync(join(x.home, "releases/v3")); x.link("v3"); x.wait(5 * MIN); assert.equal(x.restarts.length, 2);
});

test("the record says while something holds the move, and no longer when it ends", t => {
	const x = setup(t), held = () => JSON.parse(readFileSync(x.record, "utf8")).held; const { loadedAt } = JSON.parse(readFileSync(x.record, "utf8"));
	x.s.draft = "half"; x.wait(20_000); assert.equal(held(), true);
	x.s.draft = ""; x.wait(20_000); assert.equal(held(), false); assert.equal(JSON.parse(readFileSync(x.record, "utf8")).loadedAt, loadedAt);
	x.s.reload = "off"; x.s.draft = "half"; x.wait(20_000); assert.equal(held(), false, "off never moves, so nothing is held");
});
