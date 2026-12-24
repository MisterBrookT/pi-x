// @area tools @speed pr
// pi-x starts Pi sessions itself, so chat alerts, `session start` and agents work with only Pi installed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";
import { testTmux } from "../helpers/tmux-socket.mjs";
import { hubTokenPath } from "../../plugins/shared/hub-address.ts";
import { ensureTmuxServer, launchPi, piCommand } from "../../plugins/shared/launch.ts";

const skip = spawnSync("tmux", ["-V"]).status !== 0 && "tmux is not installed";
const wait = async (ok, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (ok()) return true; return ok(); };

test("no phi: launchPi starts the server and a detached Pi with its folder, env, name and prompt", { skip }, async t => {
	assert.equal(existsSync(hubTokenPath), false, "this test home has no phi hub");
	const { socket, tmux } = testTmux(t), dir = realpathSync(mkdtempSync(join(tmpdir(), "pix-launch-"))), out = join(dir, "out.json"), path = process.env.PATH;
	writeFileSync(join(dir, "pi"), `#!/usr/bin/env node\nconst fs = require("node:fs"), out = ${JSON.stringify(out)};\nfs.writeFileSync(out + ".tmp", JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), passed: process.env.LAUNCH_TEST, flags: process.execArgv })); fs.renameSync(out + ".tmp", out); setTimeout(() => {}, 60_000);\n`);
	chmodSync(join(dir, "pi"), 0o755);
	process.env.PATH = `${dir}${delimiter}${path}`;
	t.after(() => { process.env.PATH = path; rmSync(dir, { recursive: true, force: true }); });
	await launchPi(dir, { socket, name: "a.b", prompt: "it's \"$HOME\" time", sessionId: "id-1", env: { LAUNCH_TEST: "yes" } });
	assert.ok(await wait(() => existsSync(out)), "Pi started");
	const got = JSON.parse(readFileSync(out, "utf8"));
	assert.deepEqual(got.args, ["--session-id", "id-1", "--name", "a.b", "it's \"$HOME\" time"], "the prompt arrives as one untouched argument");
	assert.equal(got.cwd, dir);
	assert.equal(got.passed, "yes");
	assert.ok(got.flags.includes("--max-old-space-size=1792"));
	tmux("has-session", "-t", "=a_b");
	assert.match(String(tmux("show-options", "-g", "exit-empty")), /off/, "the server stays up when its last session ends");
	await assert.rejects(launchPi(dir, { socket, name: "a.b" }), /tmux exited with/, "a taken name is an error, not a silent no-op");
});

test("with phi's hub installed, a missing server is asked of the hub, never started here", { skip }, async t => {
	const { createServer } = await import("node:http"), { mkdirSync } = await import("node:fs"), { dirname } = await import("node:path");
	const { socket } = testTmux(t), asked = [], port = process.env.PHI_REMOTE_PORT;
	const hub = createServer((req, res) => { let body = ""; req.on("data", d => { body += d; }); req.on("end", () => { asked.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]); res.writeHead(asked.length === 1 ? 200 : 500).end("{}"); }); });
	await new Promise(ok => hub.listen(0, "127.0.0.1", ok));
	mkdirSync(dirname(hubTokenPath), { recursive: true }); writeFileSync(hubTokenPath, "tok\n");
	process.env.PHI_REMOTE_PORT = String(hub.address().port);
	t.after(() => { hub.close(); rmSync(hubTokenPath, { force: true }); if (port === undefined) delete process.env.PHI_REMOTE_PORT; else process.env.PHI_REMOTE_PORT = port; });
	await ensureTmuxServer(socket);
	assert.deepEqual(asked, [["POST", "/api/tmux", "Bearer tok", { socket }]]);
	await assert.rejects(ensureTmuxServer(socket), /could not start/);
	assert.equal(existsSync(socket), false, "no server was started from this process");
});

test("resuming a session names its file", () => {
	assert.match(piCommand({ session: "/s/x y.jsonl" }), /"\$\(command -v pi\)" --session '\/s\/x y\.jsonl'$/);
});
