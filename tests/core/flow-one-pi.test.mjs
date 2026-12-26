// @area core @speed pr
// tools 2026-12-26: pi-subagents, then phi-codex, loaded Pi's packages from our own node_modules: a second, older Pi beside the
// running one. Rule: with a Pi installed elsewhere, a start and its end load no Pi package from our folder.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url)), ours = realpathSync(join(root, "node_modules"));

test("a real Pi installed elsewhere loads none of its packages from our node_modules", { timeout: 90_000 }, async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "one-pi-"))), mods = join(base, "pi/node_modules"), home = join(base, "home"), log = join(base, "loaded.txt");
	try {
		mkdirSync(mods, { recursive: true }); mkdirSync(join(home, ".pi/agent"), { recursive: true });
		cpSync(join(ours, "@earendil-works"), join(mods, "@earendil-works"), { recursive: true });
		for (const name of readdirSync(ours)) if (!name.startsWith(".") && name !== "@earendil-works") symlinkSync(join(ours, name), join(mods, name));
		writeFileSync(join(home, ".pi/agent/settings.json"), JSON.stringify({ packages: [root] }));
		const hook = join(base, "hook.mjs");
		writeFileSync(hook, `import { registerHooks } from "node:module"; import { appendFileSync } from "node:fs";
registerHooks({ load(url, c, next) { if (url.includes("/@earendil-works/")) appendFileSync(${JSON.stringify(log)}, url + "\\n"); return next(url, c); } });`);
		const cli = join(mods, "@earendil-works/pi-coding-agent", JSON.parse(readFileSync(join(mods, "@earendil-works/pi-coding-agent/package.json"), "utf8")).bin.pi);
		const env = { PATH: process.env.PATH, HOME: home, PI_CODING_AGENT_DIR: join(home, ".pi/agent"), PHI_HOME: join(home, ".phi"), PIX_HOME: join(home, ".pix"), TMPDIR: base, PI_OFFLINE: "1" };
		const pi = spawn(process.execPath, ["--import", hook, cli, "--mode", "rpc"], { cwd: home, env, stdio: ["pipe", "pipe", "pipe"] });
		let out = "", err = ""; pi.stderr.on("data", d => { err += d; });
		const ended = new Promise(done => pi.on("exit", done));
		const answered = new Promise((ok, no) => { pi.stdout.on("data", d => { out += d; if (out.includes('"get_commands"')) ok(); }); ended.then(code => no(new Error(`pi ended with ${code}: ${err}`))); });
		pi.stdin.write('{"id":"1","type":"get_commands"}\n');
		await answered;
		assert.match(out, /"name":"health"/, `our plugins are loaded: ${err}`);
		pi.stdin.end(); await ended;
		const loaded = existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map(u => decodeURIComponent(u)) : [];
		assert.ok(loaded.some(u => u.includes(mods)), "the running Pi was seen loading");
		// PIX_TEST_PI (scripts/use-pi.mjs): the Pi these tests are meant to run on.
		const version = JSON.parse(readFileSync(join(mods, "@earendil-works/pi-coding-agent/package.json"), "utf8")).version;
		assert.equal(version, process.env.PIX_TEST_PI || version, "npm run use-pi was not run for this Pi");
		assert.deepEqual([...new Set(loaded.filter(u => u.includes(ours)))].map(u => u.split("/node_modules/").at(-1)), []);
	} finally { rmSync(base, { recursive: true, force: true, maxRetries: 5 }); }
});
