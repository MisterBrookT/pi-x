// @area tools @speed commit
// brook 2026-12-05: "simple but good code ... phase 2 = plugins/subagents/backend: find what phi actually uses, delete
// unreachable code (unused commands, dead options, compatibility shims). Keep behavior phi uses identical."
// Phi registers pi-subagents through plugins/subagents `toolsOnly`, which drops every slash command; so the upstream
// slash-command layer (/subagents, /run, /subagents-stop, ...) and what only it reached are gone.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const pkg = "plugins/subagents/backend";

test("phi never registers upstream slash commands", () => {
	assert.match(readFileSync("plugins/subagents/index.ts", "utf8"), /if \(property === "registerCommand"\) return \(\) => \{\};/);
});

test("the slash-command layer and the code only it reached are deleted", () => {
	for (const f of ["src/slash/slash-commands.js", "src/slash/prompt-workflows.js", "src/profiles/profiles.js", "src/runs/background/inspect-rpc.js", "src/shared/prompt-resources.js", "src/api/agents.js"]) {
		assert.equal(existsSync(`${pkg}/${f}`), false, `${f} is deleted`);
	}
	assert.doesNotMatch(readFileSync(`${pkg}/src/extension/index.js`, "utf8"), /registerSlashCommands/);
});

// brook 2026-12-05 (phase 2, cut 1): "features behind settings phi turns off: scheduled runs, bg_wait, the watchdog,
// missions, herdr panes, inspectors, profiles ... and the 10 disabled builtin agents" are deleted, not kept switched off.
test("features phi turns off are deleted, not switched off", () => {
	for (const f of ["src/runs/background/scheduled-runs.js", "src/runs/background/wait-tool.js", "src/watchdog/register-main.js", "src/watchdog/runtime.js",
		"src/missions/store.js", "src/inspectors/plugins.js", "src/inspectors/herdr/project-panes.js", "src/integrations/herdr-status.js", "inspector-runner.mjs", "install.mjs"]) {
		assert.equal(existsSync(`${pkg}/${f}`), false, `${f} is deleted`);
	}
	const index = readFileSync(`${pkg}/src/extension/index.js`, "utf8");
	for (const gone of ["createScheduledRunManager", "registerWaitTool", "registerMainWatchdog", "registerHerdrStatusBridge", "resolveMissionStoreLocation"]) assert.doesNotMatch(index, new RegExp(gone));
});

test("only the builtin agents phi offers ship: worker and scout", () => {
	assert.deepEqual(readdirSync(`${pkg}/agents`).sort(), ["scout.md", "worker.md"]);
});
