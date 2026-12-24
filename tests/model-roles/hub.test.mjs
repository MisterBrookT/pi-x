// @area agents @speed commit
// brook 12-19 (/model roles tab, via desk): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// Hub routes: GET /api/model-roles (roles with signed-in per entry, models, defaults), POST {role, list} validated, null =
// auto; a save writes models.yaml through the TUI's writer and stamps models-apply.json.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelRolesHub, relay } from "../../plugins/model-roles/hub.ts";
import { readApplyStamp } from "../../plugins/shared/role-models.ts";

const home = process.env.PHI_HOME, file = join(home, "models.yaml");
const SEEN = [{ provider: "phi-anthropic", id: "claude-opus-5-5", name: "Opus", signed: true }, { provider: "phi-codex", id: "gpt-6.3-astra", signed: true }, { provider: "antigravity-acp", id: "gemini-4-neon", signed: false }];
const setup = () => { mkdirSync(home, { recursive: true }); writeFileSync(file, `worker:\n${SEEN.map(m => `  - ${m.provider}/${m.id}:low`).join("\n")}\n`); writeFileSync(join(home, "models-seen.json"), JSON.stringify({ models: SEEN })); };
const route = (method, body) => modelRolesHub()({}).route(method, "/api/model-roles", async () => body);

test("GET: every role with its list and signed-in per entry, all models, the default lists", async () => {
	setup();
	const r = await route("GET");
	assert.equal(r.status, 200);
	assert.deepEqual(Object.keys(r.body.roles).slice(0, 5), ["desk", "meta", "plain", "worker", "scout"]);
	assert.deepEqual(r.body.roles.worker.map(m => [m.provider, m.thinking, m.signedIn]), [["phi-anthropic", "low", true], ["phi-codex", "low", true], ["antigravity-acp", "low", false]]);
	assert.deepEqual(r.body.models[0], { provider: "phi-anthropic", id: "claude-opus-5-5", name: "Opus", signedIn: true, eligible: false });
	assert.deepEqual(r.body.defaults, {});
	assert.ok(relay("/api/model-roles", "GET") && relay("/api/model-roles", "POST"), "relayed for the phone");
});

test("POST: writes models.yaml and stamps apply; null clears to auto; bad input is refused, file untouched", async () => {
	setup();
	const r = await route("POST", { role: "worker", list: [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "high" }, { provider: "phi-anthropic", id: "claude-opus-5-5" }] });
	assert.equal(r.status, 200);
	assert.match(readFileSync(file, "utf8"), /worker:\n {2}- phi-codex\/gpt-6.3-astra:high\n {2}- phi-anthropic\/claude-opus-5-5\n/);
	assert.equal(readApplyStamp().role, "worker");
	assert.equal(r.body.roles.worker[0].thinking, "high");
	const before = readFileSync(file, "utf8");
	for (const bad of [{ role: "worker", list: [{ provider: "x", id: "y", thinking: "turbo" }] }, { role: "../x", list: null }, { role: "worker", list: "a/b" }, { role: "worker", list: [{ provider: "x" }] }])
		assert.equal((await route("POST", bad)).status, 400, JSON.stringify(bad));
	assert.equal(readFileSync(file, "utf8"), before);
	// brook 12-19 (via tools): "one row per model in a role; effort is set on that row."
	const dup = await route("POST", { role: "worker", list: [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "low" }, { provider: "phi-codex", id: "gpt-6.3-astra", thinking: "high" }] });
	assert.equal(dup.status, 400);
	assert.match(dup.body.error, /phi-codex\/gpt-6.3-astra is already in worker; change its effort instead/);
	assert.equal(readFileSync(file, "utf8"), before);
	const auto = await route("POST", { role: "worker", list: null });
	assert.doesNotMatch(readFileSync(file, "utf8"), /^worker:/m);
	assert.ok(auto.body.auto.includes("worker"));
	assert.deepEqual(auto.body.roles.worker, [], "cleared role has no guessed defaults");
});

test("signed-in state: without a session's models-seen.json, Pi's own registry over this agent dir's auth.json", async () => {
	setup();
	writeFileSync(join(home, "models-seen.json"), "{}");
	mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
	writeFileSync(join(process.env.PI_CODING_AGENT_DIR, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "sk-test" } }));
	const r = await route("GET");
	const signed = new Set(r.body.models.filter(m => m.signedIn).map(m => m.provider));
	assert.ok(signed.has("anthropic"));
	assert.ok(!signed.has("openrouter") || process.env.OPENROUTER_API_KEY);
});

test("the Phi hub resolves the same model directory even without a Pi session", t => {
	const dir = mkdtempSync(join(tmpdir(), "pi-roles-hub-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent"), HOME: dir };
	delete env.PHI_HOME;
	const js = `const { seenFile } = await import(${JSON.stringify(new URL("../../plugins/model-roles/hub.ts", import.meta.url).href)}); console.log(seenFile());`;
	const result = spawnSync(process.execPath, ["--input-type=module", "-e", js], { env, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), join(dir, ".phi", "models-seen.json"));
});
