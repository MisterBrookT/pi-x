// @area tools @speed commit
// tools 2026-12-26 (audit): on a desktop window a failed `expect` was only stored, and the script read "Executed 1 checked UI
// action". Rule: it throws, as on browser pages, and the action is not sent twice. Real bridge and script; only the Mac helper is fake.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url), load = f => jiti.import(`../../plugins/computer/${f}.ts`);
const { currentPlatformBackend: mac } = await load("platform");
const { parseLookResponse } = await load("outline");
const bridge = await load("bridge"), { createCuaRuntime } = await load("computer-script");

const frame = { x: 0, y: 0, w: 400, h: 300 };
const root = { kind: "window", windowId: 7, windowRef: "w7", rootRef: "w7", pid: 42, appName: "Notes", bundleId: "x.notes", title: "Draft", zOrder: 1, framePoints: frame, scaleFactor: 1, isOnscreen: true, isFocused: true, isMinimized: false, isMain: true, isModal: false };
const node = (ref, role, title, children = []) => ({ ref, role, title, rect: frame, actions: role === "AXButton" ? ["AXPress"] : [], canPress: role === "AXButton", children });

/** `found`: the expected text shows up. `closes`: the window goes away with the action. */
function script({ found, closes = false }) {
	let looks = 0, acts = 0, open = true;
	Object.assign(mac, {
		ensureReady: async () => ({ permissionStatus: { accessibility: true, screenRecording: true }, lastPermissionCheckAt: Date.now() }),
		listApps: async () => [{ appName: "Notes", bundleId: "x.notes", pid: 42, isFrontmost: true }],
		listRoots: async () => open ? [root] : [],
		getFrontmost: async () => ({ appName: "Notes", bundleId: "x.notes", pid: 42, windowTitle: "Draft", windowId: 7, rootRef: "w7" }),
		focusWindow: async () => ({ focused: true }),
		observe: async () => { if (!open) throw new Error("window gone"); return parseLookResponse({ lookId: `L${++looks}`, window: { windowId: 7, rootRef: "w7", framePoints: frame, scaleFactor: 1 }, outline: node("e1", "AXWindow", "Draft", [node("e2", "AXButton", "Send")]) }); },
		act: async () => { acts++; if (closes) open = false; return { outcome: "worked", performed: { delivery: "ax" } }; },
		waitFor: async () => { if (!open) throw new Error("window gone"); return { found }; },
	});
	const call = f => p => f("id", p, undefined, undefined, {});
	const { cua } = createCuaRuntime({ operations: { find: call(bridge.executeFind), observe: call(bridge.executeObserve), act: call(bridge.executeAct) } });
	const send = async expect => { const s = await cua.look({ app: "Notes" }), ref = /(@e\d+)[^\n]*Send/.exec(s.text)[1]; return s.act({ action: "press", ref }, expect); };
	return { send, acts: () => acts };
}
after(() => bridge.shutdownComputerUseSession());
const sent = { text: "Sent", until: "present", timeoutMs: 100 };

test("desktop: a failed expect throws, and the action was sent once", async () => {
	const s = script({ found: false });
	await assert.rejects(s.send(sent), /delivered but its postcondition was not satisfied/);
	assert.equal(s.acts(), 1);
	const gone = script({ found: false, closes: true });
	await assert.rejects(gone.send(sent), /closed before the requested/);
	assert.equal(gone.acts(), 1);
});

test("desktop: an expect that holds, or none, returns the next state; a window expected to close may close", async () => {
	assert.ok((await script({ found: true }).send(sent)).id);
	assert.ok((await script({ found: false }).send()).id);
	const s = script({ found: false, closes: true });
	await s.send({ text: "Send", until: "absent", timeoutMs: 100 });
	assert.equal(s.acts(), 1);
});
