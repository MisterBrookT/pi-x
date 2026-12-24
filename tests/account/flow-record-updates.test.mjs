// @area models @speed commit
// brook 2026-12-24 (via tools): "make the shared record updates atomic so two processes cannot overwrite each other ... use a
// transaction in the existing store". Test asked for: "two real processes updating different accounts in the same record:
// both changes survive."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kv } from "../helpers/phi-state.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "record-updates-"));
const { kvUpdate } = await import("../../plugins/account/store.ts");
const HOME = process.env.PHI_HOME;
const url = p => JSON.stringify(new URL(p, import.meta.url).href);

test("two processes updating different accounts in one record keep every change", async () => {
	const each = 60;
	// Each update holds its callback for 2 ms, so the two processes really overlap.
	const js = `await import(${url("./phi-host.mjs")}); const { kvUpdate } = await import(${url("../../plugins/account/store.ts")});
		const id = process.argv[1], nap = new Int32Array(new SharedArrayBuffer(4));
		process.stdout.write("ready"); await new Promise(r => process.stdin.once("data", r));
		for (let i = 0; i < ${each}; i++) kvUpdate("accounts-usage", {}, all => { Atomics.wait(nap, 0, 0, 2); all[id] = { n: (all[id]?.n ?? 0) + 1 }; return all; });
		process.exit(0);`;
	const kids = ["a", "b"].map(id => spawn(process.execPath, ["--input-type=module", "-e", js, id], { env: process.env, stdio: ["pipe", "pipe", "inherit"] }));
	const ended = kids.map(c => new Promise(ok => c.on("exit", ok)));
	await Promise.all(kids.map(c => new Promise(ok => c.stdout.once("data", ok))));
	for (const c of kids) c.stdin.write("go");
	assert.deepEqual(await Promise.all(ended), [0, 0]);
	assert.deepEqual(kv(HOME, "accounts-usage"), { a: { n: each }, b: { n: each } });
});

test("an update that throws changes nothing, and the next one works", () => {
	kvUpdate("rec", {}, () => ({ a: 1 }));
	assert.throws(() => kvUpdate("rec", {}, all => { all.a = 2; throw new Error("no"); }), /no/);
	assert.deepEqual(kv(HOME, "rec"), { a: 1 });
	assert.deepEqual(kvUpdate("rec", {}, all => ({ ...all, b: 2 })), { a: 1, b: 2 });
});
