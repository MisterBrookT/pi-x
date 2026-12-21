// @area agents @speed pr
// brook 12-16: "a desk role: one session above all meta sessions, for brook's overall status talks. /session desk makes the
// current session the desk. Exactly one desk; setting a second moves it (the old one goes back to plain pi). Meta sessions
// show under the desk on the board and hub /api/groups; their parent is the desk."
// Rule (brook 12-21): /session desk sets the role and puts every live meta under it, through the hub's parent links. A second desk takes the metas and the first goes back to pi
// at its next input. A session that becomes meta while a desk exists goes under the desk. The board's groups show it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { groupsHub } from "../../plugins/remote/hub/groups.ts";
import registerAgents from "../../plugins/agents/index.ts";
import { host } from "../../plugins/agents/host.ts";
import { hubClient } from "../../plugins/agents/run.ts";
import agentsConfig from "./fixtures/roles.mjs";

const token = "d".repeat(40), tools = ["read", "bash", "edit", "write", "chat", "question", "subagent", "session", "check", "vcc_recall"];

process.env.PHI_CHAT_DIR = mkdtempSync(join(tmpdir(), "phi-desk-chat-")); // never the real chat board
function session(id, hub, deskTickMs, more = {}) {
	const handlers = new Map(), commands = new Map(), entries = [], notes = [], s = { tools: [...tools] };
	const pi = {
		on: (n, h) => handlers.set(n, h), registerCommand: (n, c) => commands.set(n, c), registerTool: () => {},
		getActiveTools: () => [...s.tools], setActiveTools: t => { s.tools = t.filter(x => tools.includes(x)); },
		setModel: async () => true, setThinkingLevel: () => {}, getSessionName: () => id,
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
	};
	registerAgents(pi, async () => agentsConfig, { host: host(pi), hub, on: () => false, ...(deskTickMs ? { deskTickMs } : {}), ...more });
	const ctx = { model: undefined, modelRegistry: { getAll: () => [], find: () => undefined }, sessionManager: { getEntries: () => entries, getSessionId: () => id }, ui: { notify: (m, level) => notes.push({ m, level }) } };
	const role = () => entries.filter(e => e.customType === "phi-agent").at(-1)?.data.role ?? "pi";
	return { s, notes, role, start: () => handlers.get("session_start")({}, ctx), input: text => handlers.get("input")({ text }, ctx) };
}

test("/session desk puts the metas under it; a second desk takes them and the first goes back to pi; a new meta goes under the desk", async t => {
	const phiHome = mkdtempSync(join(tmpdir(), "phi-desk-"));
	process.env.PHI_HOME = phiHome;
	const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [groupsHub({ phiHome, runsDir: join(phiHome, "runs"), tickMs: 50 })] });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const put = (id, x = {}) => fetch(`${base}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name: id, cwd: "/w", busy: false, messages: [], ...x, ...(x.role ? { role: x.role } : {}) }) });
	const board = async () => (await fetch(`${base}/api/groups`, { headers })).json();
	const parentOf = async id => (await board()).sessions.find(s => s.id === id)?.parent;
	const until = async (f, what) => { for (const end = Date.now() + 5000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await f()) return; assert.fail(what); };
	for (const id of ["tools", "ml", "learn"]) await put(id, { role: "meta" });
	await put("kestrel", { parent: "ml" });
	await put("travel", { role: "meta" });
	await fetch(`${base}/api/groups/parent`, { method: "POST", headers, body: JSON.stringify({ session: "travel", parent: "learn" }) }); // brook's drag
	await put("deskA", { role: "desk" }); await put("deskB", { role: "desk" });
	const api = hubClient({ port: hub.port, token });

	const a = session("deskA", api);
	await a.start();
	await a.input("/session desk");
	assert.equal(a.role(), "desk");
	assert.deepEqual(a.s.tools, tools, "desk inherits the session's active tools");
	await until(async () => (await parentOf("tools")) === "deskA" && (await parentOf("ml")) === "deskA" && (await parentOf("learn")) === "deskA", "the metas go under the desk");
	assert.equal(await parentOf("kestrel"), "ml", "a meta's own sessions stay under it");
	await until(async () => (await parentOf("travel")) === "deskA", "brook 12-21: metas always sit under the desk, a drag included");
	const g = (await board()).groups.find(x => x.id === "deskA");
	assert.deepEqual(g.members.sort(), ["learn", "ml", "tools", "travel"], "the board's groups show the metas under the desk");

	const b = session("deskB", api);
	await b.start();
	await b.input("/session desk");
	await until(async () => (await parentOf("tools")) === "deskB" && (await parentOf("ml")) === "deskB" && (await parentOf("learn")) === "deskB", "a second desk takes the metas");
	assert.equal(await parentOf("travel"), "deskB");
	assert.deepEqual(await a.input("hello"), { action: "continue" });
	assert.equal(a.role(), "pi", "the first desk goes back to plain pi");
	assert.deepEqual(a.s.tools, tools, "handing off desk preserves the session's tools");
	assert.match(a.notes.at(-1).m, /session deskB is the desk now/);
	assert.equal(b.role(), "desk");

	await put("news");
	const n = session("news", api);
	await n.start();
	await n.input("/session meta");
	await until(async () => (await parentOf("news")) === "deskB", "a new meta goes under the desk");
	assert.ok((await board()).groups.find(x => x.id === "deskB").members.includes("news"));
});

// tools 12-17 (bug in the first desk): started from tools' bash (`PHI_AGENT=desk pi`), the desk landed under tools and
// none of the 4 metas moved: the desk was not on the hub yet when it took the role, and a desk under a meta makes that
// meta's link a loop. The desk never has a parent, and it keeps placing the metas until they are under it.
test("a desk started from a meta's bash (PHI_AGENT=desk, its snapshot naming that meta as parent) has no parent and gets all 4 metas", async t => {
	const phiHome = mkdtempSync(join(tmpdir(), "phi-desk-env-"));
	process.env.PHI_HOME = phiHome;
	const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [groupsHub({ phiHome, runsDir: join(phiHome, "runs"), tickMs: 50 })] });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const put = (id, x = {}) => fetch(`${base}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name: id, cwd: "/w", busy: false, messages: [], ...x, ...(x.role ? { role: x.role } : {}) }) });
	const board = async () => (await fetch(`${base}/api/groups`, { headers })).json();
	const metas = ["tools", "ml", "learn", "life"];
	for (const id of metas) await put(id, { role: "meta" });
	await put("desk", { parent: "tools" }); // its snapshot names the session whose bash started it
	const d = session("desk", hubClient({ port: hub.port, token }), 50);
	const old = process.env.PHI_AGENT;
	process.env.PHI_AGENT = "desk";
	try { await d.start(); } finally { if (old === undefined) delete process.env.PHI_AGENT; else process.env.PHI_AGENT = old; }
	assert.equal(d.role(), "desk");
	await put("desk", { role: "desk", parent: "tools" });
	for (const end = Date.now() + 5000; ; await new Promise(r => setTimeout(r, 50))) {
		const b = await board(), parent = id => b.sessions.find(s => s.id === id)?.parent;
		if (parent("desk") === undefined && metas.every(m => parent(m) === "desk")) break;
		assert.ok(Date.now() < end, `desk parent ${parent("desk")}; metas ${metas.map(m => `${m}->${parent(m)}`).join(", ")}`);
	}
	assert.deepEqual((await board()).groups.find(g => g.id === "desk").members.sort(), [...metas].sort());
});

// brook 12-21: "a desk is demoted only by a live session that is still there. If the claimant is gone (no live Pi with that
// id), the previous desk keeps or gets the desk back at its next tick instead of staying plain. And a demotion is loud:
// a 4u item or a chat line to the old desk, not only a ui.notify nobody reads." (16:12 a throwaway PHI_AGENT=desk check
// session claimed the shared kv, exited, and the real desk went plain.)
import { claimDesk, deskNow } from "../../plugins/agents/desk.ts";
async function takeoverHub(t) {
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-desk-take-"));
	const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [groupsHub({ phiHome: process.env.PHI_HOME, runsDir: join(process.env.PHI_HOME, "runs"), tickMs: 50 })] });
	t.after(() => hub.close());
	const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const put = id => fetch(`http://127.0.0.1:${hub.port}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name: id, cwd: "/w", busy: false, messages: [] }) });
	return { api: hubClient({ port: hub.port, token }), put };
}
const until = async (f, what) => { for (const end = Date.now() + 5000; Date.now() < end; await new Promise(r => setTimeout(r, 30))) if (await f()) return; assert.fail(what); };

test("12-21: a claimant that is not live does not demote the desk; the desk takes it back at its next tick, quietly", async t => {
	const { api, put } = await takeoverHub(t);
	await put("realDesk");
	const told = [], d = session("realDesk", api, 40, { claimGraceMs: 0, tell: (to, m) => told.push([to, m]) });
	await d.start(); await d.input("/session desk");
	assert.equal(deskNow(), "realDesk");
	claimDesk("throwaway"); // a test session took the desk and exited: never on the hub
	await until(() => deskNow() === "realDesk", "the desk retakes the kv");
	assert.equal(d.role(), "desk", "still the desk");
	assert.deepEqual(await d.input("hi"), { action: "continue" });
	assert.equal(d.role(), "desk");
	assert.deepEqual(told, []);
});

test("12-21: a live claimant still demotes the desk, and the old desk gets a chat line, not only a notify", async t => {
	const { api, put } = await takeoverHub(t);
	await put("realDesk"); await put("newDesk");
	const told = [], d = session("realDesk", api, 40, { claimGraceMs: 0, tell: (to, m) => told.push([to, m]) });
	await d.start(); await d.input("/session desk");
	claimDesk("newDesk");
	await until(() => d.role() === "pi", "a live claimant demotes the desk");
	assert.equal(deskNow(), "newDesk");
	assert.equal(told.length, 1); assert.equal(told[0][0], "realDesk"); assert.match(told[0][1], /newDesk is the desk now/);
	assert.equal(d.notes.at(-1).level, "warning");
});

// brook 12-20/12-21 (~/.phi/workers/stability-3.md item 2): "when the desk takes or retakes the desk, it relinks every meta
// whose parent is not the desk (not only those under the remembered old desk). A parent that is not a live session never
// forms a group." And "a session started in a meta's area (cwd under the meta's folder) with no parent should sit under
// that meta." Rules: metas always sit under the desk; a dead parent is repaired (area meta, else none); a parentless plain
// session goes under the meta whose cwd holds its cwd most closely.
test("12-21: a retaking desk relinks metas under any non-desk parent, repairs dead parents, and files area sessions under their meta", async t => {
	process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-desk-groups-"));
	const hub = await startRemoteHub({ token, port: 0, transports: [], plugins: [groupsHub({ phiHome: process.env.PHI_HOME, runsDir: join(process.env.PHI_HOME, "runs"), tickMs: 50 })] });
	t.after(() => hub.close());
	const base = `http://127.0.0.1:${hub.port}`, headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
	const put = (id, x = {}) => fetch(`${base}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name: id, cwd: "/w", busy: false, messages: [], ...x, ...(x.role ? { role: x.role } : {}) }) });
	const link = (session, parent) => fetch(`${base}/api/groups/parent`, { method: "POST", headers, body: JSON.stringify({ session, parent }) });
	const parentOf = async id => (await (await fetch(`${base}/api/groups`, { headers })).json()).sessions.find(s => s.id === id)?.parent;
	await put("realDesk"); await put("other");
	await put("tools", { role: "meta", cwd: "/w/tools" }); await put("ml", { role: "meta", cwd: "/w/ml" });
	await put("finbench", { cwd: "/w/ml/finbench" }); // no parent, in ml's area
	await put("stray", { cwd: "/elsewhere" });
	await put("orphan", { cwd: "/w/tools/x", parent: "ghost" }); // its parent is not a live session
	await link("tools", "other"); // under some non-desk session
	await link("ml", "deadClaimant"); // under the dead claimant that took the desk
	const d = session("realDesk", hubClient({ port: hub.port, token }), 40, { claimGraceMs: 0, tell: () => {} });
	await d.start(); await d.input("/session desk");
	claimDesk("deadClaimant");
	await until(async () => deskNow() === "realDesk" && (await parentOf("tools")) === "realDesk" && (await parentOf("ml")) === "realDesk", "metas under any non-desk parent move to the desk");
	await until(async () => (await parentOf("finbench")) === "ml", "a parentless session in ml's area goes under ml");
	await until(async () => (await parentOf("orphan")) === "tools", "a dead parent is repaired to the area's meta");
	assert.equal(await parentOf("stray"), undefined, "outside every area: stays without a parent");
});
