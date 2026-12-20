// @area agents @speed commit
// brook 12-19 (via tools/phi): "Pi startup 6.6 s, target < 1.5 s." yaml (74 files) was the largest personal import at
// load, through shared/role-models.ts. Reading models.yaml at startup must not load `yaml`; the small reader equals
// yaml.parse on the defaults and on the writer's output, anything else falls back to yaml, and the writer keeps comments.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { DEFAULT_MODELS_YAML, readRoleModels, readSimpleYaml, setRole } from "../../plugins/shared/role-models.ts";

const home = process.env.PHI_HOME, file = join(home, "models.yaml");
const mod = fileURLToPath(new URL("../../plugins/shared/role-models.ts", import.meta.url));

test("reading models.yaml does not load yaml", () => {
	mkdirSync(home, { recursive: true }); writeFileSync(file, DEFAULT_MODELS_YAML.replace("worker:", "# note\nworker:"));
	const js = `const m = await import(${JSON.stringify(mod)}); const r = m.readRoleModels(); m.pickForRole("worker", [{ provider: "phi-codex", id: "gpt-6.3-astra" }]);
		const { createRequire } = await import("node:module"); const req = createRequire(${JSON.stringify(mod)});
		const loaded = Object.keys(req.cache).filter(f => /node_modules\\/yaml\\//.test(f));
		console.log(JSON.stringify({ roles: Object.keys(r.table), error: r.error ?? null, loaded }));`;
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", js], { env: process.env, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	const out = JSON.parse(r.stdout.trim().split("\n").at(-1));
	assert.deepEqual(out.roles, ["auto", "desk", "meta", "plain", "worker", "scout"]);
	assert.equal(out.error, null);
	assert.deepEqual(out.loaded, [], "no yaml module loaded");
});

test("the reader equals yaml.parse on the defaults and on the writer's output", () => {
	assert.deepEqual(readSimpleYaml(DEFAULT_MODELS_YAML), parse(DEFAULT_MODELS_YAML));
	mkdirSync(home, { recursive: true }); writeFileSync(file, DEFAULT_MODELS_YAML.replace("worker:", "# my worker note\nworker:"));
	setRole("desk", [{ provider: "antigravity-acp", id: "gemini-4-neon", thinking: "high" }, { provider: "phi-anthropic", id: "claude-opus-5-5" }]);
	setRole("reviewer", [{ provider: "phi-codex", id: "gpt-6.3-astra", thinking: "xhigh" }]);
	const text = readFileSync(file, "utf8");
	assert.match(text, /# my worker note\nworker:/, "the writer keeps comments");
	assert.match(text, /^# Model per role/m);
	assert.deepEqual(readSimpleYaml(text), parse(text));
	assert.ok(readSimpleYaml(text), "the writer's output takes the fast path");
});

test("anything else falls back to yaml with the same result", () => {
	for (const t of ["desk: [phi-anthropic/claude-opus-5-5]\n", "desk:\n  - 'phi-anthropic/claude-opus-5-5:low'\n", "desk:\n\tx\n", "desk:\n  - a/b\n   - c/d\n", "desk:\n"])
		assert.equal(readSimpleYaml(t), undefined, t);
	mkdirSync(home, { recursive: true });
	writeFileSync(file, "desk: [phi-anthropic/claude-opus-5-5:low]\nscout:\n  - \"phi-codex/gpt-6.3-astra\"\n");
	const { table, error } = readRoleModels();
	assert.equal(error, undefined);
	assert.deepEqual(table.desk, [{ provider: "phi-anthropic", id: "claude-opus-5-5", thinking: "low" }]);
	assert.deepEqual(table.scout, [{ provider: "phi-codex", id: "gpt-6.3-astra" }]);
	writeFileSync(file, "desk: [unclosed\n");
	assert.match(readRoleModels().error ?? "", /using the default models/, "a broken file still reports through yaml");
});
