// @area agents @speed commit
// 2026-12-25 (phi draws the Roles tab itself): scripts/model-roles.mjs is how phi reads and saves the roles. Its output, its exit
// codes and its error texts are what phi relies on.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/model-roles.mjs", import.meta.url));
const SEEN = [{ provider: "phi-anthropic", id: "claude-opus-5-5", name: "Opus", signed: true }, { provider: "phi-codex", id: "gpt-6.3-astra", signed: false }];
function scratch(t) {
	const home = mkdtempSync(join(tmpdir(), "phi-roles-cmd-")), file = join(home, "models.yaml");
	t.after(() => rmSync(home, { recursive: true, force: true }));
	mkdirSync(join(home, "agent"));
	writeFileSync(file, `worker:\n${SEEN.map(m => `  - ${m.provider}/${m.id}:low`).join("\n")}\n`);
	writeFileSync(join(home, "models-seen.json"), JSON.stringify({ models: SEEN }));
	const run = (...args) => { const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, PHI_HOME: home, PI_CODING_AGENT_DIR: join(home, "agent") } }); return { code: r.status, body: JSON.parse(r.stdout), stderr: r.stderr }; };
	return { home, file, run };
}

test("read prints the roles, every model and the thinking levels", t => {
	const { run } = scratch(t), r = run("read");
	assert.equal(r.code, 0, r.stderr);
	assert.deepEqual(Object.keys(r.body), ["roles", "auto", "defaults", "families", "models", "thinking"]);
	assert.deepEqual(r.body.roles.worker.map(m => [m.id, m.thinking, m.signedIn]), [["claude-opus-5-5", "low", true], ["gpt-6.3-astra", "low", false]]);
});

test("set saves a list and prints the new state; null puts the role back on auto", t => {
	const { home, file, run } = scratch(t);
	const r = run("set", "--role", "worker", "--list", JSON.stringify([{ provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "high" }]));
	assert.equal(r.code, 0, JSON.stringify(r));
	assert.deepEqual(r.body.roles.worker, [{ provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "high", signedIn: true }]);
	assert.match(readFileSync(file, "utf8"), /worker:\n {2}- phi-anthropic\/claude-opus-5-5:high\n/);
	assert.ok(existsSync(join(home, "models-apply.json")), "running sessions are told");
	assert.ok(run("set", "--role", "worker", "--list", "null").body.auto.includes("worker"));
	assert.doesNotMatch(readFileSync(file, "utf8"), /^worker:/m);
});

test("a refused call exits 2 with only the page's error text, and saves nothing", t => {
	const { file, run } = scratch(t), before = readFileSync(file, "utf8"), one = m => JSON.stringify([m]);
	for (const [args, error] of [
		[["set", "--role", "../x", "--list", "null"], /^role must be a role name$/],
		[["set", "--list", "null"], /^role must be a role name$/],
		[["set", "--role", "worker"], /^list must be an array of up to 20 models, or null for auto$/],
		[["set", "--role", "worker", "--list", "not json"], /^list must be an array/],
		[["set", "--role", "worker", "--list", one({ provider: "x" })], /^each entry needs provider and id$/],
		[["set", "--role", "worker", "--list", one({ provider: "x", id: "y", thinking: "turbo" })], /^thinking must be one of/],
		[["set", "--role", "worker", "--list", one({ provider: "x", id: "y" })], /^x\/y is outside the available Pi model scope$/],
		[["read", "--session", "../x"], /^session must be a session id$/],
		[["read", "--what", "x"], /^unknown flag --what$/],
		[[], /^unknown command$/],
	]) {
		const r = run(...args);
		assert.equal(r.code, 2, JSON.stringify([args, r]));
		assert.deepEqual(Object.keys(r.body), ["error"]);
		assert.match(r.body.error, error);
	}
	assert.equal(readFileSync(file, "utf8"), before);
});
