// @area tools @speed commit
// 2026-12-26: after `/tool` stop every computer call said "session is shutting down" until Pi restarted. Pi loads extensions with
// jiti, where an importing file keeps the first value of an `export let`: the closed scheduler. Real bridge, loaded with jiti as Pi does.
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url), load = f => jiti.import(`../../plugins/computer/${f}.ts`);

test("computer works again after a stop, also after a second one", async () => {
	const { currentPlatformBackend: mac } = await load("platform"), bridge = await load("bridge");
	Object.assign(mac, { ensureReady: async () => ({ lastPermissionCheckAt: Date.now() }), listRoots: async () => [], listApps: async () => [] });
	const find = () => bridge.executeFind("id", {}, undefined, undefined, {});
	await find();
	for (let i = 0; i < 2; i++) { await bridge.shutdownComputerUseSession(); await find(); }
	await bridge.shutdownComputerUseSession();
});
