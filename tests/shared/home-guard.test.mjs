// @area core @speed commit
// tools 2026-12-26 (the rule of phi #372): a test started without tests/helpers/hermetic.mjs used the real ~/.phi and ~/.pi/agent.
// Rule: in a test process both refuse to be the real one, with the right command in the error. A normal process is not affected.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { withoutPreload } from "../../scripts/preload-check.mjs";

const root = join(import.meta.dirname, "../.."), helper = join(root, "tests/helpers/hermetic.mjs"), real = userInfo().homedir;
const env = { ...process.env, HOME: real };
for (const k of Object.keys(env)) if (/^PHI_|^PIX_HOME$|^PI_CODING_AGENT_DIR$|^NODE_TEST_CONTEXT$|^NODE_OPTIONS$/.test(k)) delete env[k];

test("a test process may not use the real ~/.phi or ~/.pi/agent; with the preload, or outside a test, nothing changes", t => {
	const dir = mkdtempSync(join(tmpdir(), "home-guard-")), file = join(dir, "plain.test.mjs");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const run = (code, args = [], more = {}) => { writeFileSync(file, code); return spawnSync(process.execPath, [...args, "--test", file], { env: { ...env, ...more }, encoding: "utf8" }); };
	const use = name => `import { ${name} } from ${JSON.stringify(join(root, "plugins/shared/phi-home.ts"))}; console.log("home=" + ${name}());`;
	for (const [name, home] of [["phiHome", ".phi"], ["userPhi", ".phi"], ["agentHome", ".pi/agent"], ["userAgent", ".pi/agent"], ["pixHome", ".pix"]]) {
		const plain = run(use(name)); assert.equal(plain.status, 1, name);
		assert.ok(plain.stdout.includes(`may not use the real ~/${home}: run it with node --import ./tests/helpers/hermetic.mjs`), plain.stdout);
		assert.equal(run(use(name), ["--import", helper]).status, 0, name);
		const normal = spawnSync(process.execPath, ["--input-type=module", "-e", use(name)], { env, encoding: "utf8" });
		assert.equal(normal.stdout.trim(), `home=${join(real, home)}`, normal.stderr);
	}
	assert.equal(run(use("phiHome"), [], { PHI_HOME: join(dir, "p") }).status, 0, "a home of its own");
	assert.equal(run(use("pixHome"), [], { PIX_HOME: join(dir, "x") }).status, 0, "a ~/.pix of its own");
	assert.equal(run(use("pixHome"), ["--import", helper], { PIX_HOME: join(real, ".pix") }).status, 0, "the preload drops an inherited PIX_HOME");
});

test("the writers a test reaches first refuse too: account, chat, 4u, health and usage", t => {
	const dir = mkdtempSync(join(tmpdir(), "home-guard-w-")), file = join(dir, "w.test.mjs");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// Each only computes its path or fails before a write; HOME is the real one, so nothing here may get further.
	for (const [what, code] of Object.entries({
		account: 'const { nativeStore } = await import("ROOT/plugins/account/native-store.ts"); nativeStore.dir();',
		chat: 'const { chatRoot } = await import("ROOT/plugins/chat/chat.ts"); chatRoot();',
		"4u": 'const { paths } = await import("ROOT/plugins/foryou/proactive.ts"); paths();',
		jobs: 'const { jobsRoot } = await import("ROOT/plugins/job/disk.ts"); jobsRoot();',
		update: 'const { default: update } = await import("ROOT/plugins/update/index.ts"); update({});',
		health: 'const { fileWarned } = await import("ROOT/plugins/health/rules.ts"); fileWarned();',
	})) {
		writeFileSync(file, `import test from "node:test"; test("x", async () => { ${code.replaceAll("ROOT", root)} });`);
		const r = spawnSync(process.execPath, ["--test", file], { env, encoding: "utf8" });
		assert.equal(r.status, 1, what); assert.match(r.stdout, /a test may not use the real ~\/\.(phi|pix|pi\/agent)/, what);
	}
});

test("the runner's check finds a package script, a workflow step and a script that start tests without the preload", t => {
	const dir = mkdtempSync(join(tmpdir(), "preload-check-")), put = (f, text) => { mkdirSync(join(dir, f, ".."), { recursive: true }); writeFileSync(join(dir, f), text); };
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	put("package.json", '{"scripts":{"test":"node --import ./tests/helpers/hermetic.mjs --test a"}}'); put("scripts/ok.mjs", 'spawn(node, [...hermeticArgs(), "--test", f]);');
	assert.deepEqual(withoutPreload(dir), []);
	put("package.json", '{"scripts":{"x":"node --test a"}}'); put(".github/workflows/w.yml", "run: node --test-force-exit --test b"); put("scripts/bad.mjs", 'spawn(node, ["--test", f]);');
	assert.deepEqual(withoutPreload(dir).map(l => l.split(":")[0]), ["package.json", ".github/workflows/w.yml", "scripts/bad.mjs"]);
	assert.deepEqual(withoutPreload(root), [], "this repo");
	assert.match(readFileSync(join(root, "scripts/test.mjs"), "utf8"), /withoutPreload\(root\)/, "asked before every run");
});
