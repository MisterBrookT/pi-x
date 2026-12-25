// @area health @speed commit
// tools 2026-12-26: "make the log-against-session comparison a small health check": a chat message that is in the log but not in
// the receiver's session file is told; one that still waits is not lost, and one that arrived is not told.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "lost-home-"));
const { checkLostMessages } = await import("../../plugins/health/lost-messages.ts");
const { send } = await import("../../plugins/chat/chat.ts");
const { kvSet } = await import("../../plugins/shared/phidb.ts");
const HOUR = 3_600_000;

test("a message that is nowhere is lost; arrived, waiting, kept and talk-mode ones are not", async () => {
	const base = mkdtempSync(join(tmpdir(), "lost-")), root = join(base, "chat"), sessions = join(base, "sessions"), dir = join(sessions, "--w-b--"), inbox = join(root, "b/inbox");
	mkdirSync(dir, { recursive: true }); mkdirSync(join(root, "b"), { recursive: true });
	writeFileSync(join(root, "b/me.json"), JSON.stringify({ name: "b", cwd: "/w/b", pid: 1, session: "S1", at: 0 }));
	const notes = Object.fromEntries(["arrived", "lost\n\nwith two parts", "inbox", "kept", "talk", "batch"].map(x => [x, send("a", "b", x, root)]));
	for (const f of readdirSync(inbox)) if (!f.includes(notes.inbox.id)) rmSync(join(inbox, f));
	kvSet("kept:S1", [{ id: "k", m: { details: notes.kept } }]); kvSet("talk:S1", { on: true, queue: [{ m: { details: notes.talk } }] });
	const entry = o => JSON.stringify({ type: "custom_message", timestamp: new Date().toISOString(), ...o });
	writeFileSync(join(dir, "x_S1.jsonl"), ["{\"type\":\"session\"}", entry({ customType: "phi-chat", details: notes.arrived }), entry({ customType: "phi-talk-queue", content: "1. chat\nbatch" }), ""].join("\n"));
	const at = Date.now(), check = now => checkLostMessages({ now, root, sessions });
	assert.deepEqual(await check(at + 60_000), {}, "too new to judge");
	const r = await check(at + HOUR + 120_000);
	assert.match(r.fail, /^1 chat message of the last 24 h never reached the receiver's session: \S+ \S+ a to b;/);
	assert.equal((await check(at + HOUR + 180_000)).fail, r.fail, "the same text until the next look");
	rmSync(join(inbox, readdirSync(inbox)[0])); // gone from the inbox and still not in the session
	assert.match((await check(at + 3 * HOUR)).fail, /^2 chat messages/);
	assert.deepEqual(await check(at + 26 * HOUR), {}, "a day later it is no news");
});

test("an old lost message that leaves the 24 h does not change the alert; a newly lost one does", async () => {
	const base = mkdtempSync(join(tmpdir(), "lost-")), root = join(base, "chat"), sessions = join(base, "sessions"), dir = join(sessions, "--w-c--");
	mkdirSync(dir, { recursive: true }); mkdirSync(join(root, "c"), { recursive: true });
	writeFileSync(join(root, "c/me.json"), JSON.stringify({ name: "c", cwd: "/w/c", pid: 1, session: "S2", at: 0 }));
	writeFileSync(join(dir, "x_S2.jsonl"), "{\"type\":\"session\"}\n");
	const stamp = ms => new Date(ms).toLocaleString("sv-SE"), now = Date.now(), log = [now - 23 * HOUR, now - 2 * HOUR], check = at => checkLostMessages({ now: at, root, sessions });
	const write = () => writeFileSync(join(root, "log.md"), log.map((ms, i) => `### ${stamp(ms)}, a → c\n\ntext ${i}\n\n`).join(""));
	kvSet("health-lost-messages", null); write();
	const first = await check(now);
	assert.match(first.fail, /^2 chat messages/);
	const aged = await check(now + 2 * HOUR);
	assert.equal(aged.fail, first.fail, "one aged out: the same text");
	assert.deepEqual([first.run, aged.run], [stamp(log[1]), stamp(log[1])]);
	log.push(now + 2 * HOUR); write();
	const later = await check(now + 4 * HOUR);
	assert.match(later.fail, /^2 chat messages/); assert.equal(later.run, stamp(log[2])); assert.notEqual(later.fail, first.fail);
});
