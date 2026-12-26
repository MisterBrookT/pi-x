// @area agents @speed commit
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// 2026-12-25 (phi draws the Roles tab itself): scripts/model-roles.mjs is how phi reads and saves the roles. Its output, its exit
// codes and its error texts are what phi relies on.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current;

const script = fileURLToPath(new URL("../../scripts/model-roles.mjs", import.meta.url));
const SEEN = [{ provider: CLAUDE, id: "claude-opus-5-5", name: "Opus", signed: true }, { provider: CODEX, id: "gpt-6.3-astra", signed: false }];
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
	const r = run("set", "--role", "worker", "--list", JSON.stringify([{ provider: CLAUDE, id: "claude-opus-5-5", thinking: "high" }]));
	assert.equal(r.code, 0, JSON.stringify(r));
	assert.deepEqual(r.body.roles.worker, [{ provider: CLAUDE, id: "claude-opus-5-5", thinking: "high", signedIn: true }]);
	assert.match(readFileSync(file, "utf8"), new RegExp(`worker:\\n {2}- ${CLAUDE}/claude-opus-5-5:high\\n`));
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

// The next three came with the page's old route (2026-12-25): the command is the only way in now.
test("one row per model in a role: a second entry for the same model is refused", t => {
	const { file, run } = scratch(t), before = readFileSync(file, "utf8"), opus = { provider: CLAUDE, id: "claude-opus-5-5" };
	const r = run("set", "--role", "worker", "--list", JSON.stringify([{ ...opus, thinking: "low" }, { ...opus, thinking: "high" }]));
	assert.equal(r.code, 2);
	assert.match(r.body.error, new RegExp(`${CLAUDE}/claude-opus-5-5 is already in worker; change its effort instead`));
	assert.equal(readFileSync(file, "utf8"), before);
});

test("--session: a role takes only models that session may use, by its current model scope", t => {
	const { home, file, run } = scratch(t), before = readFileSync(file, "utf8");
	const snapshot = (sid, eligible, scope) => writeFileSync(join(home, `models-seen-${sid}.json`), JSON.stringify({ scope, models: SEEN.map(m => ({ ...m, eligible })) }));
	snapshot("allowed", true, "{}"); snapshot("not", false, "{}"); snapshot("stale", true, '{"patterns":[]}');
	const add = sid => run("set", "--role", "scout", "--list", JSON.stringify([{ provider: CODEX, id: "gpt-6.3-astra" }]), "--session", sid);
	for (const sid of ["not", "stale", "missing"]) assert.equal(add(sid).code, 2, sid);
	assert.equal(readFileSync(file, "utf8"), before);
	assert.equal(add("allowed").code, 0);
	assert.match(readFileSync(file, "utf8"), new RegExp(`scout:\\n {2}- ${CODEX}/gpt-6.3-astra\\n`));
});

test("no session has written the models yet: Pi's own registry over this agent dir's auth.json", t => {
	const { home, run } = scratch(t);
	rmSync(join(home, "models-seen.json"));
	writeFileSync(join(home, "agent/auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-test" } }));
	const r = run("read");
	assert.equal(r.code, 0, r.stderr);
	assert.ok(r.body.models.some(m => m.provider === "anthropic" && m.signedIn));
});
