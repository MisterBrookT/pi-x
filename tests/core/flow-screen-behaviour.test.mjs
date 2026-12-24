// @area ui-mac @speed pr
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
// brook 11-10: "stale one can of course removed... consistency part, agreed" (Phi core audit, steps 3-4).
// Behaviour, not source text: fake statuses in, then check what the Mac draws (status row, Working row, footer line) and
// what the phone payload carries (currentLiveSession: screen rows, working line, footer). Same input, same words.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { withPhiHost } from "../footer/phi-host.mjs";
import { FooterDataProvider } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/footer-data-provider.js";

process.env.PHI_HOME ??= mkdtempSync(join(tmpdir(), "phi-screen-"));
const jiti = createJiti(import.meta.url);
const registerFooter = await jiti.import("../../plugins/footer/index.ts", { default: true });
const { currentLiveSession } = await jiti.import("../../plugins/core/live-session.ts");
const { setScreenPart } = await jiti.import("../../plugins/core/screen-state.ts");

const plain = (s) => s.replace(/\x1b\]8;;[^\x07]*\x07/g, "").replace(/\x1b\[[0-9;]*m/g, "");
const usage = { input: 100, output: 50, cacheRead: 300, cacheWrite: 0, totalTokens: 450, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export async function macHarness(t) {
	const data = new FooterDataProvider("/tmp");
	t.after(() => data.dispose());
	const footerData = { getGitBranch: () => "main", getExtensionStatuses: () => data.getExtensionStatuses(), getAvailableProviderCount: () => 1, onBranchChange: (h) => data.onBranchChange(h) };
	const handlers = new Map(), sm = SessionManager.inMemory("/tmp");
	let footer, row, working;
	const pi = withPhiHost({ events: createEventBus(), on: (e, h) => handlers.set(e, [...(handlers.get(e) ?? []), h]), registerTool() {}, registerCommand() {}, registerShortcut() {}, getActiveTools: () => [], getAllTools: () => [], appendEntry() {}, sendMessage() {} });
	const ctx = {
		cwd: "/tmp", sessionManager: sm, mode: "tui", hasUI: true, isIdle: () => true, hasPendingMessages: () => false, thinkingLevel: "high",
		model: { provider: "p", id: "opus-x", name: "Opus X", reasoning: true, contextWindow: 200_000 },
		getContextUsage: () => ({ tokens: 1000, contextWindow: 200_000, percent: 0.5 }),
		ui: {
			notify() {}, setStatus: (k, v) => data.setExtensionStatus(k, v), setWorkingMessage: (m) => { working = m; },
			setWidget: (key, factory) => { if (key === "phi-status") { row?.dispose?.(); row = factory?.({ requestRender() {} }, { fg: (_c, s) => s }); } },
			setFooter: (factory) => { footer?.dispose?.(); footer = factory({ requestRender() {} }, { fg: (_c, s) => s }, footerData); },
		},
	};
	registerFooter(pi);
	const emit = async (name, event = {}) => { for (const h of handlers.get(name) ?? []) await h(event, ctx); };
	await emit("session_start");
	t.after(() => { footer?.dispose(); row?.dispose?.(); setScreenPart("status", undefined); });
	return {
		pi, ctx, sm, emit, data,
		set: (k, v) => ctx.ui.setStatus(k, v),
		footer: (w = 160) => footer.render(w).map(plain),
		row: (w = 160) => row.render(w).map(plain),
		working: () => working,
		reply: async (u = usage) => { const message = { role: "assistant", content: [{ type: "text", text: "ok" }], provider: "p", model: "opus-x", api: "x", usage: u, stopReason: "stop", timestamp: Date.now() }; sm.appendMessage(message); await emit("message_end", { message }); },
	};
}

// brook 11-17: "no need for 'remote on' ... If mac side have it, also remove it" — phi-remote is set but never drawn.
test("footer line from fake statuses: brook 12-20: one line, path then metrics, talk and model label; fits the width", async (t) => {
	const h = await macHarness(t);
	h.set("phi-remote", "remote on");
	await h.reply();
	const lines = h.footer(160), top = lines[0], stats = lines[0];
	assert.equal(lines.length, 1);
	assert.match(top, /^\/tmp \(main\)  /);
	assert.doesNotMatch(top + stats, /remote on|Memory/);
	// Which metrics show follows ~/.pi/agent/phi-footer.json; CH and context are on by default.
	assert.match(stats, /CH 75\.0%/);
	assert.match(stats, /0\.5%\/200k/);
	assert.match(stats, /(\(p\) )?opus-x high$/, "model label, thinking level on the right");
	assert.doesNotMatch(stats, /·/);
	for (const w of [1, 10, 30, 80]) for (const line of h.footer(w)) assert.ok(visibleWidth(line) <= w, `${w}: ${line}`);
});

test("status row from fake statuses: jobs, one line; nothing to say is 0 lines", async (t) => {
	const h = await macHarness(t);
	assert.deepEqual(h.row(), []);
	h.set("phi-background", "1 job running · look 18:00");
	const [line] = h.row();
	// brook 12-03: the Mac row is the phone strip (shared/strip-line.ts): spaces only, counts from the job count.
	assert.match(line, /check 18:00$/);
	assert.doesNotMatch(h.footer().join("\n"), /Waiting|background job/, "never in the footer");
});

test("parity: the Mac status row, Working row and model label are what the phone payload carries", async (t) => {
	const h = await macHarness(t);
	h.set("phi-background", "1 job running"); h.set("phi-check-time", "check 18:00");
	await h.reply();
	const rowText = h.row()[0];
	h.footer(); // the footer paint (until the one store, the payload was filled from it)
	const idle = currentLiveSession(h.pi, false);
	// brook 12-03: the phone strip is built from this status by the same function the Mac row uses.
	const { stripText } = await createJiti(import.meta.url).import("../../plugins/shared/strip-line.ts");
	assert.equal(stripText({ status: idle.screen.find((r) => r.kind === "status")?.status.text }), rowText, "phone strip == Mac strip");
	assert.equal(idle.screen.find((r) => r.kind === "working")?.working.text, "", "brook 12-03: idle, no spinner text; the job is in the strip");
	const right = h.footer()[0].match(/(\(p\) )?opus-x high$/)[0];
	assert.equal(idle.footer.right, right, "phone model label == Mac model label");
	await h.emit("agent_start");
	h.row();
	const busy = currentLiveSession(h.pi, true);
	assert.equal(h.working(), undefined, "brook 12-03: the Mac Working row keeps Pi's own text");
	assert.equal(busy.screen.find((r) => r.kind === "working")?.working.text, "Thinking...", "phone Thinking row: Pi's text only");
});

// brook 11-10 (core step 4a): "rows.status is written by a status listener, not inside footer render()".
test("a status change with no paint reaches the phone payload's status row", async (t) => {
	const h = await macHarness(t);
	h.set("phi-background", "1 job running");
	const s = currentLiveSession(h.pi, false);
	assert.equal(s.screen.find((r) => r.kind === "status")?.status.text, "1 background job running");
	h.set("phi-background", undefined);
	assert.equal(currentLiveSession(h.pi, false).screen.find((r) => r.kind === "status"), undefined, "cleared without a paint");
});

// brook 11-10 (core step 4b): the Mac Working line comes from liveSession() like the phone's, not a fake `screen: []`.
test("parity: Mac Working row == phone working row with subagents and a job in the store", async (t) => {
	const h = await macHarness(t);
	setScreenPart("subagents", [{ agent: "worker", task: "x", running: true }]);
	t.after(() => setScreenPart("subagents", undefined));
	await h.emit("agent_start");
	h.row();
	h.set("phi-background", "1 job running");
	h.row();
	assert.equal(h.working(), undefined, "brook 12-03: no wait or worker count on the Mac Working row");
	assert.equal(currentLiveSession(h.pi, true).screen.find((r) => r.kind === "working")?.working.text, "Thinking...");
});

// brook 11-10 (core step 4c): subagent rows live in the one store (setScreenPart), no second global.
test("subagent rows from setScreenPart reach the phone payload; no __phiSubagentRows", () => {
	setScreenPart("subagents", [{ agent: "worker", task: "x", running: true }]);
	try {
		const s = currentLiveSession({ events: { emit() {} } }, false);
		assert.equal(s.screen.find((r) => r.kind === "subagents")?.subagents.length, 1);
		assert.equal(s.subagents.length, 1);
		assert.equal(globalThis.__phiSubagentRows, undefined);
	} finally { setScreenPart("subagents", undefined); }
});

// brook 11-10 (core step 4d): footer.* comes from events and is cached; render() only reads it.
test("footer part is in the store before any paint; a new model reaches it on model_select; render reads it", async (t) => {
	const { screenFooter } = await jiti.import("../../plugins/core/screen-state.ts");
	const h = await macHarness(t);
	await h.reply();
	assert.equal(screenFooter().path, "/tmp (main)");
	assert.match(screenFooter().right, /opus-x high$/);
	assert.match(screenFooter().metrics, /CH 75\.0%/, "usage summed on message_end, no paint");
	h.ctx.model = { ...h.ctx.model, id: "sonnet-y" };
	await h.emit("model_select", { model: h.ctx.model });
	assert.match(currentLiveSession(h.pi, false).footer.right, /sonnet-y high$/);
	assert.match(h.footer()[0], /sonnet-y high$/);
});

// brook 11-10 (core step 4e): liveLine reads rows only; no footer.status / peerWait fallback.
test("liveWait reads the screen's status row only", async () => {
	const { liveActivity: liveWait } = await jiti.import("../../plugins/core/live-line.ts");
	assert.equal(liveWait({ footer: { status: "Waiting on x" } }), "");
	assert.equal(liveWait({ peerWait: "Waiting on y" }), "");
	assert.equal(liveWait({ screen: [{ kind: "status", status: { text: "Waiting on z", kind: "wait" } }] }), "Waiting on z");
	const { liveActivity } = await jiti.import("../../plugins/core/live-line.ts");
	assert.equal(liveActivity({ subagents: [{ running: true }] }), "", "workers come from the screen rows");
	assert.equal(liveActivity({ screen: [{ kind: "subagents", subagents: [{ running: true }] }] }), "1 worker running");
});

// brook 11-10: the /tool computer summary names the current calls (look/act), not the old roots/observe.
test("tool panel computer summary says look/act", async () => {
	const src = (await import("node:fs")).readFileSync(new URL("../../plugins/core/tool-panel.ts", import.meta.url), "utf8");
	const line = src.match(/id: "computer",[\s\S]*?summary: "([^"]+)"/)[1];
	assert.match(line, /look/); assert.match(line, /act/); assert.doesNotMatch(line, /roots|observe/);
});

// brook 12-03: "The working spinner line keeps Pi's original style: only Pi's own working text such as 'Thinking…'."
test("workingPart: only Pi's working text, never waits or helper counts", async () => {
	const { workingPart } = await jiti.import("../../plugins/core/screen-state.ts");
	const wait = { kind: "status", status: { text: "Waiting on 4u (x), check 14:36", kind: "wait" } }, subs = { kind: "subagents", subagents: [{ running: true }] };
	assert.equal(workingPart({ busy: true, screen: [wait, subs] }).text, "Thinking...");
	assert.equal(workingPart({ busy: false, screen: [wait, subs] }).text, "");
});
