// @area models @speed commit
// brook 2026-12-22 (via tools): "decouple account/providers/model-roles from app for native Pi loading and use ... preserve
// routing and signed-in selection, no copied Phi modules, do not silently disable paths."
// Rule: model-roles loads in plain Pi (no plugins/core, no state/), keeps models.yaml where Pi keeps its own files, and
// under Phi (PHI_HOME unset) takes the host's phi home so ~/.phi/models.yaml stays the file.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads model-roles without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-model-roles-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/model-roles/index.ts")] });
	await loader.reload();
	const { extensions, errors } = loader.getExtensions();
	assert.deepEqual(errors, []);
	assert.equal(extensions.length, 1);
});

test("plain Pi keeps models.yaml in its agent dir, never in ~/.phi", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-roles-home-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent"), HOME: dir }; delete env.PHI_HOME;
	const js = `const m = await import(${JSON.stringify(join(root, "plugins/shared/role-models.ts"))}); m.readRoleModels(); m.setRole("worker", [{ provider: "a", id: "b" }]); console.log(m.roleModelsFile());`;
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", js], { env, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout.trim(), join(dir, "agent", "models.yaml"));
	assert.match(await readFile(join(dir, "agent", "models.yaml"), "utf8"), /worker:\n {2}- a\/b/);
	assert.equal(existsSync(join(dir, ".phi")), false);
});

test("under Phi with PHI_HOME unset, the host's phi home is the one models.yaml", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-roles-host-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent"), HOME: dir }; delete env.PHI_HOME;
	const js = `const m = await import(${JSON.stringify(join(root, "plugins/shared/role-models.ts"))});
		const { default: roles } = await import(${JSON.stringify(join(root, "plugins/model-roles/index.ts"))});
		const handlers = new Map();
		roles({ on() {}, events: { on() {}, emit: (e, bag) => { if (e === "phi:services:query") bag.phiHome = () => ${JSON.stringify(join(dir, ".phi"))}; } } });
		console.log(m.roleModelsFile());
		process.exit(0);`;
	const r = spawnSync(process.execPath, ["--input-type=module", "-e", js], { env, encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.equal(r.stdout.trim().split("\n").at(-1), join(dir, ".phi", "models.yaml"));
});

test("the Phi hub resolves the same model directory even without a Pi session", async t => {
	const dir = await mkdtemp(join(tmpdir(), "pi-roles-hub-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent"), HOME: dir };
	delete env.PHI_HOME;
	const js = `const { seenFile } = await import(${JSON.stringify(join(root, "plugins/model-roles/hub.ts"))}); console.log(seenFile());`;
	const result = spawnSync(process.execPath, ["--input-type=module", "-e", js], { env, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	assert.equal(result.stdout.trim(), join(dir, ".phi", "models-seen.json"));
});

test("model-roles runtime files import nothing from the Phi app", async () => {
	const { readdirSync, readFileSync } = await import("node:fs");
	const dir = join(root, "plugins/model-roles");
	const phiOnly = new Set(["hub.ts", "web.ts"]);
	for (const f of readdirSync(dir, { recursive: true }).map(String).filter(f => f.endsWith(".ts") && !phiOnly.has(f) && !f.startsWith("web/"))) {
		const text = readFileSync(join(dir, f), "utf8");
		assert.doesNotMatch(text, /from "(\.\.\/)+core\/|from "(\.\.\/)+state\//, `${f} imports the Phi app`);
	}
	for (const f of ["role-models.ts"]) assert.doesNotMatch(readFileSync(join(root, "plugins/shared", f), "utf8"), /from "\.\.\/core\//, f);
});
