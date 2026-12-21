// @area tools @speed commit
// brook 2026-12-22: resume loads and works in plain Pi without the Phi app; callback errors go to the host when it
// reports them and to the console otherwise.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads resume without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-resume-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({
		cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/resume/index.ts")],
	});
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.deepEqual([...extensions[0].handlers.keys()].sort(), ["agent_end", "agent_start", "session_shutdown", "session_start"]);
});

async function reload(events, sent) {
	const { default: resume, RESUME_TEXT } = await import("../../plugins/resume/index.ts");
	const dir = await mkdtemp(join(tmpdir(), "pi-resume-dir-"));
	process.env.PHI_RESUME_DIR = dir;
	const on = {};
	resume({ events, on: (e, f) => { on[e] = f; }, sendMessage: sent }, { now: () => 1000 });
	const ctx = { sessionManager: { getSessionId: () => "s1" } };
	on.agent_start(); on.session_shutdown({ reason: "reload" }, ctx); on.session_start({}, ctx);
	await new Promise(r => setTimeout(r, 20));
	await rm(dir, { recursive: true, force: true });
	delete process.env.PHI_RESUME_DIR;
	return RESUME_TEXT;
}

test("a busy session that reloads gets its resume prompt without a host", async () => {
	const sent = [];
	const text = await reload({ emit() {} }, (m, o) => sent.push([m, o]));
	assert.equal(sent.length, 1);
	assert.equal(sent[0][0].content, text);
	assert.deepEqual(sent[0][1], { triggerTurn: true, deliverAs: "followUp" });
});

test("a failing resume send is reported to the Phi host, or to the console when none listens", async t => {
	const boom = new Error("boom");
	const bus = new EventEmitter(), seen = [];
	bus.on("phi:services:query", services => { services.reportCallbackError = e => seen.push(e); });
	await reload({ emit: (e, d) => bus.emit(e, d) }, () => { throw boom; });
	assert.deepEqual(seen, [boom]);
	const logged = t.mock.method(console, "error", () => {});
	await reload({ emit() {} }, () => { throw boom; });
	assert.deepEqual(logged.mock.calls.map(c => c.arguments[0]), [boom]);
});
