// @area tools @speed commit
// brook 2026-12-22: the editor loads and works in plain Pi without the Phi app; word-lookup errors go to the Phi host
// when it reports them and to the console otherwise.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
import { WordCompletion } from "../../plugins/editor/word-completion.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads the editor without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-editor-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({
		cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/editor/index.ts")],
	});
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.ok(extensions[0].handlers.has("session_start"));
});

test("word completion suggests the rest of a word with no host", async () => {
	const words = new WordCompletion(async prefix => `${prefix}ellent`);
	let updated = 0;
	words.onUpdate = () => { updated++; };
	assert.equal(words.suffix("an exc"), undefined);
	await new Promise(r => setTimeout(r, 10));
	assert.equal(updated, 1);
	assert.equal(words.suffix("an exc"), "ellent");
});

test("a word lookup that throws is reported to the Phi host, or to the console when none listens", async t => {
	const boom = new Error("boom");
	const bus = new EventEmitter(), seen = [];
	bus.on("phi:services:query", services => { services.reportCallbackError = e => seen.push(e); });
	new WordCompletion(() => { throw boom; }, { events: { emit: (e, d) => bus.emit(e, d) } }).suffix("abc");
	assert.deepEqual(seen, [boom]);
	const logged = t.mock.method(console, "error", () => {});
	new WordCompletion(() => { throw boom; }, { events: { emit() {} } }).suffix("abc");
	assert.deepEqual(logged.mock.calls.map(c => c.arguments[0]), [boom]);
});
