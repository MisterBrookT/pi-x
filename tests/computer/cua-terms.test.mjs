// @area tools @speed commit
// The model knows only `cua`: the backend's hints and errors name cua calls, never the backend's own tool names. Real bridge, fake Mac.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url), load = f => jiti.import(`../../plugins/computer/${f}.ts`);
const { currentPlatformBackend: mac } = await load("platform"), bridge = await load("bridge");
after(() => bridge.shutdownComputerUseSession());

test("hints and errors name cua calls", async () => {
	const frame = { x: 0, y: 0, w: 400, h: 300 };
	const root = { kind: "window", windowId: 7, windowRef: "w7", rootRef: "w7", pid: 42, appName: "Notes", bundleId: "x.notes", title: "Draft", zOrder: 1, framePoints: frame, scaleFactor: 1, isOnscreen: true, isFocused: true };
	Object.assign(mac, { ensureReady: async () => ({ lastPermissionCheckAt: Date.now() }), listRoots: async () => [root], listApps: async () => [{ appName: "Notes", bundleId: "x.notes", pid: 42, isFrontmost: true }] });
	const call = (name, params) => bridge[name]("id", params, undefined, undefined, {});
	const texts = [(await call("executeFind", {})).content[0].text];
	for (const [name, params] of [["executeObserve", { root: "Draft" }], ["executeObserve", { root: "@r99" }], ["executeSearchUi", {}], ["executeExpandUi", {}], ["executeInspectUi", {}], ["executeReadText", {}], ["executeAct", { actions: [{ action: "press", ref: "@e1" }] }], ["executeNavigateBrowser", { url: "x" }], ["executeEvaluateBrowser", { expression: "" }], ["executeLaunchBrowser", { url: "file:///x" }]])
		texts.push(await call(name, params).then(() => assert.fail(`${name} passed`), e => e.message));
	for (const t of texts) assert.doesNotMatch(t, /\b(find_roots|\w+_ui|read_text|wait_for|\w+_browser)\b/);
	assert.match(texts[0], /cua\.look\(\{ root: "@rN" \}\)/);
});
