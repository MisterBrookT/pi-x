// @area core @speed pr
// tools 2026-12-27: "one property test per class: afterwards nothing is lost and nothing happened twice", here with a second process.
// Two real processes on one scratch home take the same random steps at the same moment. Afterwards each alert was sent once, each
// asleep session started once, each 4u key has one open item, and each message is in the two search indexes once.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { checkAsync, fc } from "../helpers/props.mjs";

const plugin = p => JSON.stringify(new URL(`../../plugins/${p}`, import.meta.url).href), SAME = 4;
const code = `
const { deliverAlert } = await import(${plugin("chat/alert.ts")}), items = await import(${plugin("foryou/items.ts")});
const history = await import(${plugin("history/store.ts")}), time = await import(${plugin("health/time-store.ts")});
const { appendFileSync } = await import("node:fs"), { createInterface } = await import("node:readline");
const env = process.env, launch = async (_cwd, id) => appendFileSync(env.STARTS, id + "\\n");
const run = {
	alert: x => deliverAlert({ to: x.to, from: "health", key: x.key, text: x.text }, { launch }),
	restore: x => items.restoreItem(x.id, env.FORYOU),
	index: x => { history.indexFile(x.file); time.indexFile(x.file); },
};
console.log("ready");
createInterface({ input: process.stdin }).on("line", async l => {
	const { at, todo } = JSON.parse(l); while (Date.now() < at); // both start in the same millisecond
	try { for (const x of todo) await run[x.do](x); console.log("done"); } catch (e) { console.log(String(e.stack)); }
});`;

async function world(t) {
	const home = mkdtempSync(join(tmpdir(), "once-")), at = (...p) => join(home, ...p);
	const env = { ...process.env, PHI_HOME: at("phi"), PHI_CHAT_DIR: at("chat"), PHI_SESSIONS_DIR: at("sessions"), PHI_HISTORY_DB: at("history.db"), STARTS: at("starts"), FORYOU: at("foryou") };
	for (const d of ["phi", "chat", "sessions", "foryou"]) mkdirSync(at(d));
	writeFileSync(env.STARTS, "");
	const procs = [0, 1].map(() => {
		const p = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { env, stdio: ["pipe", "pipe", "inherit"] }), lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
		t.after(() => p.kill());
		return { next: async () => (await lines.next()).value, go: m => p.stdin.write(`${JSON.stringify(m)}\n`) };
	});
	for (const p of procs) assert.equal(await p.next(), "ready");
	/** Each process does its own list; both begin at once. */
	const both = async (a, b) => { const start = Date.now() + 5; procs[0].go({ at: start, todo: a }); procs[1].go({ at: start, todo: b }); assert.deepEqual(await Promise.all(procs.map(p => p.next())), ["done", "done"]); };
	return { env, at, both };
}

test("two processes taking the same steps at once: nothing is sent, started, opened or saved twice", { timeout: 300_000 }, async t => {
	const w = await world(t), { insertItem, closeItem, openItems } = await import("../../plugins/foryou/db.ts");
	let n = 0;
	const asleep = name => { mkdirSync(join(w.env.PHI_CHAT_DIR, name, "inbox"), { recursive: true }); writeFileSync(join(w.env.PHI_CHAT_DIR, name, "me.json"), JSON.stringify({ name, cwd: "/tmp", pid: 0, session: `id-${name}`, at: 1, status: "gone" })); return name; };
	const mail = name => readdirSync(join(w.env.PHI_CHAT_DIR, name, "inbox")).map(f => JSON.parse(readFileSync(join(w.env.PHI_CHAT_DIR, name, "inbox", f), "utf8")).text);
	const starts = name => readFileSync(w.env.STARTS, "utf8").split("\n").filter(x => x === `id-${name}`).length;
	const many = f => Array.from({ length: SAME }, (_, i) => f(i));
	const steps = {
		// Several health runs find the same fault.
		async sameAlert() {
			const to = many(() => asleep(`own${++n}`)), todo = to.map(x => ({ do: "alert", to: x, key: "disk", text: "full" }));
			await w.both(todo, todo);
			for (const x of to) { assert.equal(mail(x).length, 1, "one alert"); assert.equal(starts(x), 1, "one start for one alert"); }
		},
		// Two faults at once, one asleep owner.
		async twoAlerts() {
			const to = many(() => asleep(`own${++n}`)), of = key => to.map(x => ({ do: "alert", to: x, key, text: "bad" }));
			await w.both(of("disk"), of("memory"));
			for (const x of to) { assert.equal(mail(x).length, 2, "both alerts"); assert.equal(starts(x), 1, "one start for two alerts"); }
		},
		async restore() {
			const pairs = many(() => { const key = `intake:x:${++n}`; return [0, 1].map(() => { const it = insertItem({ title: "ask", source: "x", sourceKey: key }, w.env.FORYOU, { kind: "direct-prompt" }); closeItem(it.id, "done", w.env.FORYOU); return { do: "restore", id: it.id, key }; }); });
			await w.both(pairs.map(p => p[0]), pairs.map(p => p[1]));
			for (const [p] of pairs) assert.equal(openItems(w.env.FORYOU).filter(i => i.source_key === p.key).length, 1, "one open item per key");
		},
		async index() {
			const files = many(i => join(w.env.PHI_SESSIONS_DIR, `s${i}.jsonl`));
			for (const f of files) { if (!existsSync(f)) appendFileSync(f, `${JSON.stringify({ type: "session", id: f })}\n`); for (let i = 0; i < 5; i++) { const id = `m${++n}`; appendFileSync(f, `${JSON.stringify({ type: "message", id, timestamp: new Date(1.8e12 + n * 1e4).toISOString(), message: { role: "user", content: [{ type: "text", text: `kumquat ${id}` }] } })}\n`); } }
			const todo = files.map(file => ({ do: "index", file }));
			await w.both(todo, todo);
			const db = new DatabaseSync(w.env.PHI_HISTORY_DB, { readOnly: true });
			const saved = Number(db.prepare("SELECT count(*) n FROM docs").get().n), wrote = files.reduce((s, f) => s + readFileSync(f, "utf8").split("kumquat").length - 1, 0); db.close();
			assert.equal(saved, wrote, "each message indexed once");
		},
	};
	await checkAsync(fc.asyncProperty(fc.array(fc.constantFrom(...Object.keys(steps)), { minLength: 1, maxLength: 8 }), async todo => { for (const s of todo) await steps[s](); }), Number(process.env.PHI_FC_RUNS ?? 25));
});
