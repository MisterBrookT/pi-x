// @area tools @speed commit
// brook 2026-12-22: history, editor and resume load and work in plain Pi without the Phi app; under Phi the host adds
// the specialist exposure through the lazy host services.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads history without the Phi app and registers both tools as they are", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-history-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({
		cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/history/index.ts")],
	});
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.deepEqual([...extensions[0].tools.keys()].sort(), ["history_read", "history_search"]);
	for (const { definition } of extensions[0].tools.values()) assert.equal(definition.exposure, undefined);
});

test("under Phi the host's withSpecialistExposure wraps both tools", async () => {
	const { default: registerHistory } = await import("../../plugins/history/index.ts");
	const events = new EventEmitter(), tools = [];
	events.on("phi:services:query", services => { services.withSpecialistExposure = tool => ({ ...tool, exposure: "deferred" }); });
	registerHistory({ events: { emit: (e, d) => events.emit(e, d) }, on() {}, registerTool: tool => tools.push(tool) });
	assert.deepEqual(tools.map(t => [t.name, t.exposure]), [["history_search", "deferred"], ["history_read", "deferred"]]);
});
