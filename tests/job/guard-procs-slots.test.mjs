// @area job/subagents @speed pr
// brook 2026-12-19: "Job process-count cap (extends #81's memory guard): knob knobs.jobs.maxProcs (default 64), warn the
// session at 80%, kill the job tree above it, and the job's end message says why ('killed: 71 processes over the 64 cap')."
// brook 2026-12-19: "at most 2 heavy jobs at once across the whole Mac (all sessions). Heavy = npm ci/install, pnpm/yarn
// install, test suites (node --test, scripts/test*.mjs, npm test, pytest, vitest, playwright), browser runs ... A third heavy
// job waits for a slot and says so ... then starts by itself. Add a knob knobs.jobs.heavySlots (default 2). Test the
// classifier, waiting and stale-slot freeing."
// brook 2026-12-19: "guard plain bash too ... a light command passes at once while both slots are busy; a heavy one waits,
// then runs and frees its slot; a timeout blocks with the holders named; a slot is released after an error."
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventBus } from "@earendil-works/pi-coding-agent";

const { watchMemory, treeRss, treeUse, footprints } = await import("../../plugins/job/memory.ts");
const { isHeavy, takeSlot, tryTake } = await import("../../plugins/job/slots.ts");
const { JOB_DEFAULTS } = await import("../../plugins/job/config.ts");
const { default: registerJob } = await import("../../plugins/job/index.ts");

test("process cap: defaults; a fake tree counts its processes; 80% warns once, above the cap kills and says why", async () => {
	assert.equal(JOB_DEFAULTS.maxProcs, 64); assert.equal(JOB_DEFAULTS.heavySlots, 2);
	const ps = ["10 1 100", ...Array.from({ length: 70 }, (_, i) => `${100 + i} 10 50`), "999 1 5"].join("\n");
	assert.deepEqual(treeUse(treeRss(ps, 10)), { kb: 100 + 70 * 50, procs: 71 });
	let procs = 10; const warns = [], kills = [];
	const w = watchMemory("7", { pid: () => process.pid, warn: t => warns.push(t), kill: r => kills.push(r), read: async () => ({ kb: 1, procs }), knobs: () => ({ ...JOB_DEFAULTS }), tickMs: 10 });
	await new Promise(r => setTimeout(r, 50)); assert.equal(warns.length + kills.length, 0);
	procs = 55; await new Promise(r => setTimeout(r, 60));
	assert.equal(warns.length, 1); assert.match(warns[0], /55 processes, over 80% of the 64 cap/);
	procs = 71; await new Promise(r => setTimeout(r, 60));
	assert.deepEqual(kills, ["killed: 71 processes over the 64 cap (config.json knobs.jobs.maxProcs)"]);
	w.stop();
});

test("memory guard: compressed memory counts; a process without a footprint counts with its rss", () => {
	const line = "=".repeat(70), one = (name, pid, bytes) => `${line}\n${name} [${pid}]: 64-bit    Footprint: ${bytes} B (16384 bytes per page)\n${line}\n\nAuxiliary data:\n    phys_footprint: ${bytes + 9} B\n    phys_footprint_peak: ${bytes * 2} B\n\n`;
	const foot = footprints(`${one("node", 11, 615 * 2 ** 20)}${one("Codex (A) [x]", 10, 1024)}footprint: Unable to find pid for process matching '12'\n${line}\nSummary Footprint: 644874240 B\n${line}\n`);
	assert.deepEqual([...foot], [[11, 615 * 1024], [10, 1]]);
	const tree = treeRss("10 1 3000\n11 10 34000\n12 11 500\n13 1 7", 10);
	assert.deepEqual([...tree], [[10, 3000], [11, 34000], [12, 500]]);
	assert.deepEqual(treeUse(tree, foot), { kb: 3000 + 615 * 1024 + 500, procs: 3 });
	assert.deepEqual(treeUse(tree), { kb: 37500, procs: 3 });
	assert.equal(treeRss("10 1 3000", 99), undefined);
});

test("heavy classifier: installs, test suites and browser runs; everything else is light", () => {
	for (const c of ["npm ci --no-audit", "cd x && npm install", "pnpm install", "yarn", "yarn install", "node --test tests/a.test.mjs", "PHI_PACKAGES=$PWD node --import ./h.mjs --test x", "node scripts/test.mjs --tier pr", "npm test", "npm run test:unit", "pytest -q", "uv run pytest", "npx vitest run", "npx playwright test"]) assert.ok(isHeavy(c), c);
	for (const c of ["ls", "git status", "node scripts/checks.mjs", "npm run build", "cat package.json | grep test", "gh pr list", "rg pytest docs"]) assert.ok(!isHeavy(c), c);
});

test("slots: a third heavy waits, names the holders, takes the slot when one frees; a dead pid's slot is freed", async () => {
	const dir = mkdtempSync(join(tmpdir(), "slots-"));
	const a = await takeSlot({ cmd: "npm test", session: "docapp", n: 2, dir }), b = await takeSlot({ cmd: "npx playwright test", session: "phi", n: 2, dir });
	let said = ""; const c = takeSlot({ cmd: "npm ci", session: "me", n: 2, dir, tickMs: 10, onWait: t => { said = t; } });
	await new Promise(r => setTimeout(r, 40));
	assert.equal(said, "waiting for a heavy slot: 2 busy (docapp: npm test, phi: playwright)");
	a.release(); const got = await c; assert.ok(got.release, "took the freed slot"); assert.ok(got.waitedMs >= 30);
	b.release(); got.release(); assert.deepEqual(readdirSync(dir), []);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "heavy-0"), JSON.stringify({ pid: 999999, session: "gone", cmd: "npm ci", at: 1 }));
	writeFileSync(join(dir, "heavy-1"), JSON.stringify({ pid: 999998, session: "gone", cmd: "npm ci", at: 1 }));
	const r = tryTake({ pid: process.pid, session: "me", cmd: "npm test", at: 2 }, 2, dir);
	assert.ok(r.path, "a stale slot (dead pid) is freed and taken");
});

function harness(dir) {
	const handlers = new Map();
	registerJob({ events: createEventBus(), registerMessageRenderer() {}, registerTool() {}, on(n, h) { handlers.set(n, h); }, sendMessage() {} }, globalThis, Date.now, { slotDir: dir, slotTickMs: 10, knobs: () => ({ ...JOB_DEFAULTS }) });
	const ctx = { cwd: "/w/me", sessionManager: { getSessionName: () => "me" } };
	return { call: (id, command, timeout) => handlers.get("tool_call")({ toolName: "bash", toolCallId: id, input: { command, timeout } }, ctx), result: (id, isError = false) => handlers.get("tool_result")({ toolName: "bash", toolCallId: id, content: [{ type: "text", text: "out" }], isError }) };
}

test("bash: light passes at once while both slots are busy; heavy waits then runs and frees; timeout blocks naming holders; error releases", async () => {
	const dir = mkdtempSync(join(tmpdir(), "slots-bash-")), h = harness(dir);
	const a = await takeSlot({ cmd: "npm test", session: "docapp", n: 2, dir }), b = await takeSlot({ cmd: "npx playwright test", session: "phi", n: 2, dir });
	const t0 = Date.now(); assert.equal(await h.call("l", "git status"), undefined); assert.ok(Date.now() - t0 < 50, "light is never delayed");
	const blocked = await h.call("t", "npm ci", 0.05);
	assert.equal(blocked.block, true); assert.match(blocked.reason, /no heavy slot within 0.05 s: 2 busy \(docapp: npm test, phi: playwright\)/);
	const waiting = h.call("w", "npm ci", 5);
	setTimeout(() => a.release(), 60);
	assert.equal(await waiting, undefined, "ran after a slot freed");
	const out = h.result("w");
	assert.match(out.content[0].text, /^waited \d+ s for a heavy slot: held by docapp \(npm test\), phi \(npx playwright test\)/);
	assert.equal(readdirSync(dir).length, 1, "its slot is freed on the result; only b's remains");
	await h.call("e", "pytest", 5); assert.equal(readdirSync(dir).length, 2);
	h.result("e", true); assert.equal(readdirSync(dir).length, 1, "released after an error");
	b.release();
});
