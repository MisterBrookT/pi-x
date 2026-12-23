// @area ui-mac @speed commit
// brook 11-11 (via 4u): "Footer: GO." The fixed-slot footer model:
// Line 1: path (branch). brook 2026-11-24: "no need for goal and pin, time proves it; todo is goal actually; remove these."
// So line 1 has no pins and no goal state any more.
// brook 11-17: "for footer simplicity, no need for 'remote on' on ipad/iphone side, no need for 'memory', remove them.
// If mac side have it, also remove it, keep consistent." So no "remote on" and no Memory link, Mac or phone.
// links.json is dropped from the footer entirely. brook 12-20: ONE line: path (branch)  metrics  notices (talk, health) | model
// right-aligned; narrow widths drop pieces in a fixed order (tests/footer/flow-one-line.test.mjs).
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Fixture home: an old pins.json (must be ignored), 2 links in links.json, hub token, 18 held 4u batches (set before any import reads homedir()).
const home = mkdtempSync(join(tmpdir(), "foot-slots-"));
const agent = join(home, ".pi/agent/phi-remote"), pro = join(home, ".phi/proactive");
mkdirSync(agent, { recursive: true }); mkdirSync(pro, { recursive: true });
writeFileSync(join(agent, "token"), "t".repeat(32));
writeFileSync(join(agent, "links.json"), JSON.stringify([{ label: "Kestrel main", url: "http://localhost:3301/" }, { label: "Experiments", url: "http://localhost:3320/" }]));
const pins = (a, b) => writeFileSync(join(agent, "pins.json"), JSON.stringify([{ title: a, url: "http://localhost:3301/kestrel/results-preview", kind: "link", at: 1 }, { title: b, url: "http://localhost:3330", kind: "link", at: 2 }]));
pins("Kestrel review", "Kestrel cookbook");
Object.assign(process.env, { HOME: home, PHI_HOME: join(home, ".phi"), PHI_PROACTIVE_DIR: pro });

const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const footer = await jiti.import("../../plugins/footer/index.ts", { default: true });
const { footerNotices } = await jiti.import("../../plugins/footer/status-text.ts");
const { phoneFooter } = await jiti.import("../../plugins/core/screen-state.ts");

const strip = (s) => s.replace(/\x1b\]8;;[^\x07]*\x07/g, "");
async function mac(t, statuses) {
	const handlers = new Map();
	const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	let fac;
	const ctx = { hasUI: true, cwd: join(home, "workspace/tools/phi"), sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => [], getBranch: () => [] }, ui: { setFooter: (f) => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "anthropic", id: "claude-opus", name: "Opus" }, getContextUsage: () => undefined };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	const f = fac({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => "main" });
	t.after(() => f.dispose());
	return (w) => f.render(w).map(strip);
}
const working = () => new Map([["phi-goal", "goal on, 1/10"], ["phi-remote", "remote on"], ["phi-health", "Working late until 22:09"]]); // phi-goal: a status an old session may still set

for (const w of [200, 120, 80]) {
	test(`Mac footer at width ${w}: one line: path first (no pins, no goal, no remote/Memory), health beside the stats, never '4u N held' (brook 11-12)`, async (t) => {
		const lines = (await mac(t, working()))(w);
		assert.equal(lines.length, 1, "brook 12-20: one footer line");
		const l1 = lines[0], l2 = lines[0];
		assert.ok(l1.length <= w);
		assert.doesNotMatch(l1 + l2, /Kestrel|Experiments/, "no pins.json, no links.json in the footer");
		assert.doesNotMatch(l1 + l2, /goal on/, "brook 11-24: no goal state");
		assert.match(l1, /^~\/workspace\/tools\/phi \(main\)  /);
		assert.doesNotMatch(l1 + l2, /remote on|Memory/, "brook 11-17: no 'remote on', no Memory");
		assert.match(l2, /Working late until 22:09/); assert.doesNotMatch(l2, /held/, "no 4u held count (brook 11-12)");
		assert.ok(l2.trimEnd().endsWith("claude-opus"), "model right-aligned");
	});
}

test("Mac footer: narrow, the path shortens from the left and the model stays", async (t) => {
	const r = await mac(t, working());
	const l = r(30)[0].replace(/\x1b\[[0-9;]*m/g, "");
	assert.ok(l.length <= 30, JSON.stringify(l));
	assert.match(l, /^….*phi +claude-opus$/, "path shortened with …, model kept");
});

// brook 11-17: phone gets the same model, no memory field; 11-24: no pins, no state.
test("phone footer fields come from the same model: metrics, notices, model; no pins or state", async (t) => {
	await mac(t, working());
	const p = phoneFooter();
	assert.ok(!("pins" in p) && !("state" in p));
	assert.equal(p.notices, "Working late until 22:09");
	assert.ok(!("memory" in p) || !p.memory, "no memory (brook 11-17)");
	assert.ok(!("links" in p));
});

test("brook 11-12: the footer never shows '4u N held'; notices are talk and health only", async () => {
	const m = new Map([["phi-health", "☾"]]);
	assert.equal(footerNotices(m), "☾");
	assert.equal(footerNotices(new Map()), undefined);
});

// brook 11-13 16:42 (via 4u): after a reload the footer's "remote on" was gone for a while. Pi clears the status map on
// reload but keeps the same object (brook 11-17: remote no longer shows; 11-24: nor goal, so this uses the health status); the footer's hook on it stayed wired to the instance the reload replaced.
test("after a reload, a status set on the same map is drawn by the new footer at once", async (t) => {
	const statuses = new Map([["phi-health", "Working late until 22:09"]]);
	const instance = async () => {
		const handlers = new Map(), paints = [];
		const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
		withPhiHost(pi); footer(pi);
		let fac;
		const ctx = { hasUI: true, cwd: join(home, "workspace/tools/phi"), sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => [], getBranch: () => [] }, ui: { setFooter: (f) => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "anthropic", id: "m" }, getContextUsage: () => undefined };
		for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
		const f = fac({ requestRender: () => paints.push(1) }, { fg: (_c, s) => s }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => "main" });
		return { f, paints, line: () => f.render(200).map(strip).join("\n") };
	};
	statuses.__phiWatched = true; // the mark the code before this fix left on a live session's map: the first reload onto the fix must not throw
	const old = await instance();
	assert.match(old.line(), /Working late/);
	// The reload: Pi drops the old footer, clears the map, a new plugin instance installs its footer, then the health status is set again.
	old.f.dispose(); statuses.clear();
	const now = await instance(); t.after(() => now.f.dispose());
	assert.doesNotMatch(now.line(), /Working late/);
	const before = now.paints.length;
	statuses.set("phi-health", "Working late until 22:09");
	assert.ok(now.paints.length > before, "the new footer is asked to repaint");
	assert.match(now.line(), /Working late/, "and its text has the status, with no other event");
	statuses.delete("phi-health");
	assert.doesNotMatch(now.line(), /Working late/, "a cleared status goes at once too");
});

// tools 12-24: /reload printed "extension ctx is stale". Pi shuts the old instance down, then a status lands on the kept map
// before the new footer is up: the old hook asked its dead pi for the host.
test("between shutdown and the new footer, a status set on the map never reaches the old instance", async (t) => {
	const statuses = new Map();
	const instance = async () => {
		const handlers = new Map(); let stale = false, fac;
		const live = () => { if (stale) throw new Error("This extension ctx is stale after session replacement or reload."); };
		const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
		withPhiHost(pi);
		const events = pi.events;
		Object.defineProperty(pi, "events", { get() { live(); return events; } });
		footer(pi);
		const ctx = { hasUI: true, cwd: join(home, "workspace/tools/phi"), sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => { live(); return null; }, getEntries: () => [], getBranch: () => [] }, ui: { setFooter: (f) => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} } };
		const fire = async (n, e = {}) => { for (const h of handlers.get(n) ?? []) await h(e, ctx); };
		await fire("session_start");
		const f = fac({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => "main" });
		return { f, fire, kill: () => { stale = true; }, line: () => f.render(200).map(strip).join("\n") };
	};
	const old = await instance();
	await old.fire("session_shutdown", { reason: "reload" });
	old.kill();
	assert.doesNotThrow(() => statuses.set("phi-health", "Working late until 22:09"));
	assert.doesNotThrow(() => { statuses.delete("phi-health"); statuses.clear(); });
	statuses.set("phi-health", "Working late until 22:09");
	const now = await instance(); t.after(() => now.f.dispose());
	assert.match(now.line(), /Working late/, "a status set in the gap is on the new footer");
	statuses.delete("phi-health");
	// A late shutdown of the old instance must not unhook the new one.
	await old.fire("session_shutdown", { reason: "reload" });
	statuses.set("phi-health", "Working late until 22:09");
	assert.match(now.line(), /Working late/);
});
