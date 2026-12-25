// @area tools @speed pr @mac
// pix.app's own program, compiled here: background jobs, and a server that shows and asks nothing.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before } from "node:test";
import { PixApp } from "../../apps/pix/client.ts";
import { checkSignature, compile } from "../../apps/pix/app.mjs";

const dir = mkdtempSync(join(tmpdir(), "p-")), app = join(dir, "pix.app"), pix = join(app, "Contents/MacOS/pix");
const ended = (child) => new Promise((r) => child.on("exit", (code, signal) => r(code ?? signal)));
const until = async (ok) => { while (!ok()) await new Promise((r) => setTimeout(r, 20)); };

before(() => {
	for (const d of ["MacOS", "Helpers"]) mkdirSync(join(app, "Contents", d), { recursive: true });
	cpSync("apps/pix/Info.plist", join(app, "Contents/Info.plist"));
	compile(["apps/pix/main.swift"], pix);
	compile(["apps/pix/desk.swift"], join(app, "Contents/Helpers/desk"));
});

test("--run gives back the job's exit code, and passes signals on", async () => {
	assert.equal(spawnSync(pix, ["--run", "/bin/sh", "-c", "exit 7"]).status, 7);
	assert.equal(spawnSync(pix, ["--run", "/nonexistent"]).status, 127);
	assert.equal(spawnSync(pix, ["--run", "/bin/sh", "-c", "kill -9 $$"]).status, 137);
	const ready = join(dir, "ready");
	const job = spawn(pix, ["--run", "/bin/sh", "-c", `trap 'exit 42' TERM; touch ${ready}; while :; do sleep 0.05; done`]);
	await until(() => existsSync(ready));
	job.kill("SIGTERM");
	assert.equal(await ended(job), 42);
});

test("the server answers, runs only its own helpers, and leaves on quit", async () => {
	let server;
	const client = new PixApp({ path: app, folder: join(dir, "run"), launch: async (_app, folder) => { server = spawn(pix, ["serve", folder], { stdio: "ignore" }); } });
	const have = await client.permissions();
	assert.deepEqual(Object.values(have).map((v) => typeof v), ["boolean", "boolean", "boolean"]);
	await assert.rejects(client.tool("sh", ["-c", "true"]), /no such helper/);
	await assert.rejects(client.tool("desk", ["pid", "no such app"]), /is not running/);
	const second = spawn(pix, ["serve", join(dir, "run")], { stdio: "ignore" });
	assert.equal(await ended(second), 0, "a second server steps back");
	await client.permissions();
	const gone = ended(server);
	await client.quit();
	assert.equal(await gone, 0);
});

test("an ad hoc signature is refused: macOS would drop the permissions at every update", () => {
	execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "ignore" });
	assert.throws(() => checkSignature(app), /ad hoc/);
});
