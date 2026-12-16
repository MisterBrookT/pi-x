// @area 4u @speed pr
// brook 2026-12-09: "Build phi's ONE 4u intake for outside senders ... CLI add/resolve --source --key; dedupe key is
// source+key; stdout one JSON line {id,status}; exit 0 ok, 2 bad args, 1 phi failure; text cut to 300 chars with '…';
// source 'health' refused. HTTP: POST /api/foryou/intake, Bearer hub token, the same reply JSON; 400 bad args."
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forYouHub } from "../../plugins/foryou/hub.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";
import { insertItem, openItems, allItems } from "../../plugins/foryou/db.ts";

const cli = new URL("../../scripts/4u.mjs", import.meta.url).pathname;
const sandbox = (dir = mkdtempSync(join(tmpdir(), "4u-intake-"))) => Object.assign((...args) => {
	const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, PHI_PROACTIVE_DIR: dir } });
	return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : undefined, err: r.stderr };
}, { dir });

test("CLI refuses outside adds but can resolve an existing notice", () => {
	const run = sandbox(), k = ["--source", "mlinfra", "--key", "job"];
	const r = run("add", ...k, "--text", "job failed");
	assert.equal(r.code, 2);
	assert.match(r.err, /4u add refused/);
	assert.deepEqual(openItems(run.dir), []);
	const item = insertItem({ title: "legacy notice", source: "mlinfra", sourceKey: "intake:mlinfra:job" }, run.dir, { kind: "direct-prompt" });
	assert.deepEqual(run("resolve", ...k, "--why", "rerun ok").out, { id: item.id, status: "resolved" });
	assert.match(allItems(run.dir).find(i => i.id === item.id).closed_why, /rerun ok/);
	assert.deepEqual(run("resolve", ...k).out, { id: "", status: "not_found" });
	assert.equal(run("resolve", "--source", "mlinfra").code, 2);
	const broken = mkdtempSync(join(tmpdir(), "4u-intake-"));
	writeFileSync(join(broken, "foryou.db"), "not a database");
	assert.equal(sandbox(broken)("resolve", ...k).code, 1);
});

test("HTTP: POST /api/foryou/intake needs the hub token and has the same semantics", async t => {
	const dir = mkdtempSync(join(tmpdir(), "4u-intake-")), token = "intake-token-1234567890";
	const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
	t.after(() => hub.close());
	const post = (body, auth = true) => fetch(`http://127.0.0.1:${hub.port}/api/foryou/intake`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
	const add = { op: "add", source: "mlinfra", key: "j1", text: "j1 down", refs: ["r"] };
	assert.equal((await post(add, false)).status, 401);
	const rejected = await post(add);
	assert.equal(rejected.status, 400);
	assert.match(JSON.stringify(await rejected.json()), /4u add refused/);
	assert.deepEqual(openItems(dir), []);
	assert.equal((await post({ op: "x" })).status, 400);
});
