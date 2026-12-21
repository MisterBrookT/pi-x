// @area tools @speed pr
// brook 11-10 (phi arch step 2): "make this whole thing easy to manage. Simple is greatest." A /reload loads fresh
// plugin modules; an interval the old copy did not clear keeps running beside the new one (idle CPU, double polls).
// Load the non-remote plugins that start intervals, start a session, shut it down, reload them: no interval survives
// the shutdown, and a reload starts the same number again (not double).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { createEventBus } from "@earendil-works/pi-coding-agent";

const PLUGINS = ["../../plugins/core/capabilities.ts", "../../plugins/footer/index.ts", "../../plugins/health/index.ts", "../../plugins/phi-anthropic/index.ts", "../../plugins/phi-codex/index.ts", "../../plugins/terminal-support/index.ts"];

// Track live intervals: every setInterval adds its handle, clearInterval removes it.
const live = new Set();
const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
globalThis.setInterval = (...a) => { const h = realSet(...a); live.add(h); return h; };
globalThis.clearInterval = h => { live.delete(h); return realClear(h); };

async function session() {
	const jiti = createJiti(import.meta.url, { moduleCache: false });
	const handlers = new Map(), disposers = [];
	const pi = new Proxy({ events: createEventBus(), on: (e, h) => handlers.set(e, [...(handlers.get(e) ?? []), h]), getActiveTools: () => [], getAllTools: () => [], getThinkingLevel: () => "off" }, { get: (t, k) => k in t ? t[k] : () => {} });
	const fake = { requestRender() {}, terminal: { write() {}, setProgramStatus() {}, columns: 80, rows: 24 } };
	const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s };
	const footerData = { getGitBranch: () => "main", getExtensionStatuses: () => new Map(), getAvailableProviderCount: () => 1, onBranchChange: () => () => {} };
	const keep = c => { if (c?.dispose) disposers.push(() => c.dispose()); try { c?.render?.(80); } catch {} };
	const ctx = {
		cwd: "/tmp", mode: "tui", hasUI: true, isIdle: () => true, hasPendingMessages: () => false, model: undefined, scopedModels: [],
		modelRegistry: { find: () => undefined, getAvailable: () => [], getAll: () => [], registerProvider() {} },
		sessionManager: { getEntries: () => [], getBranch: () => [], getSessionId: () => "t", getSessionFile: () => undefined, getLeafId: () => "leaf", getCwd: () => "/tmp", getSessionName: () => undefined },
		getContextUsage: () => undefined,
		ui: new Proxy({
			setWidget: (_k, f) => { if (typeof f === "function") keep(f(fake, theme)); },
			setFooter: f => { if (typeof f === "function") keep(f(fake, theme, footerData)); },
		}, { get: (t, k) => k in t ? t[k] : () => {} }),
	};
	const { registerServices } = await jiti.import("../../plugins/remote/session/services.ts");
	registerServices(pi, [process.cwd()]);
	for (const p of PLUGINS) (await jiti.import(p, { default: true }))(pi);
	const emit = async (e, ev = {}) => { for (const h of handlers.get(e) ?? []) { try { await h(ev, ctx); } catch {} } };
	await emit("session_start", { reason: "startup" });
	return { shutdown: async () => { await emit("session_shutdown", { reason: "reload" }); for (const d of disposers) d(); } };
}

test("no plugin interval survives a reload, and a reload does not double them", async t => {
	const dir = mkdtempSync(join(tmpdir(), "phi-timers-"));
	for (const [k, v] of Object.entries({ PI_CODING_AGENT_DIR: dir, PHI_HOME: dir, HOME: dir })) { const old = process.env[k]; process.env[k] = v; t.after(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; }); }
	const before = live.size;
	const a = await session();
	const first = live.size - before;
	assert.ok(first > 0, "the plugins start some intervals");
	await a.shutdown();
	assert.equal(live.size - before, 0, "every interval cleared on session_shutdown/dispose");
	const b = await session();
	assert.equal(live.size - before, first, "a reload starts the same intervals again, not twice");
	await b.shutdown();
	assert.equal(live.size - before, 0);
});

test("non-remote plugins clear every setInterval and name its period", async () => {
	const { execSync } = await import("node:child_process");
	const { readFileSync } = await import("node:fs");
	const root = new URL("../..", import.meta.url).pathname;
	const files = execSync("git ls-files 'plugins/**/*.ts'", { cwd: root, encoding: "utf8" }).trim().split("\n").filter(f => !f.startsWith("plugins/remote/"));
	const bad = [];
	for (const f of files) {
		const s = readFileSync(root + f, "utf8");
		const sets = (s.match(/(?<![.\w])setInterval\(/g) ?? []).length, clears = (s.match(/clearInterval\(|stopSingle\(/g) ?? []).length;
		for (const m of s.matchAll(/(?<![.\w])(?:setInterval|singleInterval)\(.*,\s*(?:[\w.]+ \?\? )?(\d[\d_*\s]*)\)/g)) bad.push(`${f}: setInterval every ${m[1].trim()} ms (name it: const X_MS = ...; // why)`);
		if (sets > clears) bad.push(`${f}: ${sets} setInterval, ${clears} clears (use singleInterval or clear it on session_shutdown/dispose)`);
	}
	assert.deepEqual(bad, []);
});
