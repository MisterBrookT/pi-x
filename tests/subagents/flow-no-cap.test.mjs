// @area background/subagents @speed commit
// @passes-on-base path update for the packages/subagents -> plugins/subagents/backend move
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const root = new URL("../..", import.meta.url).pathname;
const files = dir => readdirSync(join(root, dir)).flatMap(n => {
	const p = join(dir, n);
	return statSync(join(root, p)).isDirectory() ? files(p) : /\.(ts|mjs|js|sh|patch)$|^[^.]+$/.test(n) ? [p] : [];
});

// Rule (brook 11-09): no subagent ceiling at all. "Each agent decides on its own; if an error happens, fix the error instead of adding a gate."
test("11-09 brook: no code path in plugins/ or scripts/ limits how many subagents start", async () => {
	// plugins/subagents/backend is upstream pi-subagents code (moved from packages/ 12-05) and keeps its own defaults.
	// Naming a cap key only to delete it from upstream's config.json is fine; setting one is not.
	const CAP = /agents\.atOnce|agent-caps|AGENT_SPAWNS_PER|(globalConcurrencyLimit|maxActiveAsyncRunsPerSession|maxSubagentSpawnsPer(Run|Session)|maxTasks)\s*:|PI_SUBAGENT_MAX_SPAWNS_PER_\w+\s*\??=/;
	const hits = ["plugins", "scripts"].flatMap(files).filter(f => !f.startsWith("plugins/subagents/backend/") && CAP.test(readFileSync(join(root, f), "utf8")));
	assert.deepEqual(hits, []);

	const { configDefaults } = await import("../../plugins/core/config.ts");
	assert.ok(!("agents" in configDefaults().knobs));

	const { simplifySubagent, subagentRequest } = await import("../../plugins/subagents/simple-subagent.ts");
	const { validateToolArguments } = await import("@earendil-works/pi-ai");
	const tool = simplifySubagent({ name: "subagent", label: "Subagent", description: "", parameters: {}, execute: async () => ({ content: [] }) });
	const validate = args => validateToolArguments(tool, { type: "toolCall", id: "t", name: "subagent", arguments: args });
	const tasks = Array.from({ length: 12 }, (_, i) => ({ agent: "scout", task: `t${i}` }));
	const request = subagentRequest(validate({ action: "start", tasks }));
	let received;
	await new Function("runs", `return (async()=>{${request.options.script}})()`)({ all: async c => { received = c; } });
	assert.equal(received.length, 12);

	const { quietSubagentAttention: clearAgentLimits } = await import("../../plugins/background/subagent-settings.ts");
	const cfg = join(mkdtempSync(join(tmpdir(), "nocap-")), "config.json");
	writeFileSync(cfg, JSON.stringify({ globalConcurrencyLimit: 4, maxActiveAsyncRunsPerSession: 4, maxSubagentSpawnsPerRun: 8, maxSubagentSpawnsPerSession: 24, parallel: { maxTasks: 4, concurrency: 4 }, other: 1 }));
	clearAgentLimits(cfg);
	assert.equal(JSON.parse(readFileSync(cfg, "utf8")).other, 1);
	assert.equal("parallel" in JSON.parse(readFileSync(cfg, "utf8")), false);
});
