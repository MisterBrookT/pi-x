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
import { openItems, allItems } from "../../plugins/foryou/db.ts";

const cli = new URL("../../scripts/4u.mjs", import.meta.url).pathname;
const sandbox = (dir = mkdtempSync(join(tmpdir(), "4u-intake-"))) => Object.assign((...args) => {
	const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...process.env, PHI_PROACTIVE_DIR: dir } });
	return { code: r.status, out: r.stdout.trim() ? JSON.parse(r.stdout) : undefined, err: r.stderr };
}, { dir });

test("CLI: add, same key updates, same text unchanged, resolve, then the key opens a new item", () => {
	const run = sandbox(), k = ["--source", "mlinfra", "--key", "job-7"];
	const a = run("add", ...k, "--text", "job 7 failed", "--ref", "r1");
	assert.equal(a.code, 0); assert.equal(a.out.status, "added"); assert.match(a.out.id, /^\w+$/);
	assert.deepEqual(run("add", ...k, "--text", "job 7 failed twice").out, { id: a.out.id, status: "updated" });
	assert.deepEqual(run("add", ...k, "--text", "job 7 failed twice").out, { id: a.out.id, status: "unchanged" });
	assert.equal(run("add", "--source", "other", "--key", "job-7", "--text", "x").out.status, "added", "the key is source+key");
	assert.deepEqual(run("resolve", ...k, "--why", "rerun ok").out, { id: a.out.id, status: "resolved" });
	const nf = run("resolve", ...k); assert.equal(nf.code, 0); assert.deepEqual(nf.out, { id: "", status: "not_found" });
	const b = run("add", ...k, "--text", "job 7 failed again");
	assert.equal(b.out.status, "added"); assert.notEqual(b.out.id, a.out.id);
	const items = allItems(run.dir).filter(i => i.source === "mlinfra");
	assert.equal(items.length, 2); assert.match(items.find(i => i.id === a.out.id).closed_why, /rerun ok/);
	assert.deepEqual(items.find(i => i.id === a.out.id).refs, ["r1"]);
});

test("CLI: text is one line cut to 300 chars with …; health and bad args exit 2; phi failure exits 1", () => {
	const run = sandbox();
	const r = run("add", "--source", "s", "--key", "k", "--text", `a\nb ${"x".repeat(400)}`);
	const it = openItems(run.dir).find(i => i.id === r.out.id);
	assert.equal(it.title.length, 300); assert.ok(it.title.endsWith("…")); assert.ok(it.title.startsWith("a b x"));
	assert.equal(run("add", "--source", "health", "--key", "k", "--text", "t").code, 2);
	assert.equal(run("add", "--source", "s", "--key", "k").code, 2, "no text");
	assert.equal(run("add", "--source", "s", "--text", "t").code, 2, "no key");
	assert.equal(run("nope").code, 2);
	assert.equal(run("add", "--bogus", "1").code, 2);
	const broken = mkdtempSync(join(tmpdir(), "4u-intake-")); writeFileSync(join(broken, "foryou.db"), "not a database");
	assert.equal(sandbox(broken)("add", "--source", "s", "--key", "k", "--text", "t").code, 1);
});

test("HTTP: POST /api/foryou/intake needs the hub token and has the same semantics", async t => {
	const dir = mkdtempSync(join(tmpdir(), "4u-intake-")), token = "intake-token-1234567890";
	const hub = await startRemoteHub({ token, port: 0, home: dir, plugins: [forYouHub({ dir })] });
	t.after(() => hub.close());
	const post = (body, auth = true) => fetch(`http://127.0.0.1:${hub.port}/api/foryou/intake`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
	const add = { op: "add", source: "mlinfra", key: "j1", text: "j1 down", refs: ["r"] };
	assert.equal((await post(add, false)).status, 401);
	const a = await (await post(add)).json(); assert.equal(a.status, "added");
	assert.deepEqual(await (await post({ ...add, text: "j1 still down" })).json(), { id: a.id, status: "updated" });
	assert.deepEqual(await (await post({ op: "resolve", source: "mlinfra", key: "j1", why: "up" })).json(), { id: a.id, status: "resolved" });
	assert.equal((await (await post(add)).json()).status, "added");
	assert.equal((await post({ ...add, source: "health" })).status, 400);
	assert.equal((await post({ op: "x" })).status, 400);
});
