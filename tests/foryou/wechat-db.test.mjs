// @area 4u @speed commit
// 4u read no WeChat from 2026-12-15 on: the hub dropped the command it called ("spawn wechat-cli ENOENT"). It now reads
// msgsync's msg.db, read-only. Every name, id and text here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { localTime, writeMsgDb } from "../helpers/msg-db.mjs";
import { adapters, expandSources } from "../../plugins/foryou/proactive-sources.ts";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const tmp = () => mkdtempSync(join(tmpdir(), "fy-wx-"));
const all = (file, extra = {}) => ({ kind: "wechat-all", id: "all", name: "WeChat", file, ...extra });

test("msg.db: recent chats newest first, no official accounts, other sources or excluded chats; me and the file go along", async () => {
	const now = Date.now(), file = writeMsgDb(join(tmp(), "msg.db"), [
		{ chatId: "wxid_maple", id: 1, chat: "Maple", sender: "Maple", at: now - HOUR, text: "hi" },
		{ chatId: "1@chatroom", id: 1, chat: "Lab", group: true, sender: "Birch", at: now - 2 * HOUR, text: "hi all" },
		{ chatId: "2@chatroom", id: 1, chat: "Noisy", group: true, sender: "Birch", at: now, text: "x" },
		{ chatId: "gh_shop", id: 1, chat: "Shop", sender: "Shop", at: now, text: "sale" },
		{ chatId: "wxid_old", id: 1, chat: "Old", sender: "Old", at: now - 5 * DAY, text: "old" },
		{ chatId: "oc_x", id: "om_1", chat: "Feishu chat", source: "feishu", sender: "Elm", at: now, text: "x" },
	]);
	const got = await expandSources([all(file, { me: "brook", exclude: ["Noisy"] })]);
	assert.deepEqual(got.map(s => [s.kind, s.id, s.name, s.chat, s.me, s.file]), [["wechat", "wxid_maple", "WeChat: Maple", "private", "brook", file], ["wechat", "1@chatroom", "WeChat: Lab", "group", "brook", file]]);
	assert.equal((await expandSources([all(file, { max: 1 })])).length, 1);
});

test("msg.db: the newest n messages, oldest first, by time then id; voice text kept; a system line has no sender", async () => {
	const at = Date.now() - HOUR, base = { chatId: "wxid_maple", chat: "Maple", sender: "Maple", at };
	const file = writeMsgDb(join(tmp(), "msg.db"), [
		{ ...base, id: 9, text: "nine" }, { ...base, id: 10, text: "ten", sender: "brook" },
		{ ...base, id: 11, at: at + MIN, type: "语音", text: "[语音 3s] call me" },
		{ ...base, id: 12, at: at + 2 * MIN, type: "系统", text: "recalled a message" },
		{ ...base, id: 2, at: at - MIN, text: "two" },
		{ ...base, chatId: "wxid_twin", id: 50, at: at + 3 * MIN, text: "another person with the same name" },
	]);
	for (const src of [{ kind: "wechat", id: "wxid_maple", name: "x", file }, (await expandSources([all(file)])).find(s => s.id === "wxid_maple")]) {
		const m = await adapters.wechat.fetch(src);
		assert.deepEqual(m.map(x => [x.id, x.sender, x.text]), [["2", "Maple", "two"], ["9", "Maple", "nine"], ["10", "brook", "ten"], ["11", "Maple", "[语音 3s] call me"], ["12", "", "recalled a message"]]);
		assert.equal(m[1].time, localTime(at));
		assert.deepEqual((await adapters.wechat.fetchN(src, 2)).map(x => x.id), ["11", "12"]);
	}
});

test("msg.db is only read: a write-protected file in a write-protected folder works and nothing is left beside it", async () => {
	const dir = tmp(), file = writeMsgDb(join(dir, "msg.db"), [{ chatId: "wxid_maple", id: 1, chat: "Maple", sender: "Maple", at: Date.now(), text: "hi" }]);
	const before = readFileSync(file); chmodSync(file, 0o444); chmodSync(dir, 0o555);
	try { const [src] = await expandSources([all(file)]); assert.equal((await adapters.wechat.fetch(src)).length, 1); } finally { chmodSync(dir, 0o755); }
	assert.deepEqual(readdirSync(dir), ["msg.db"]); assert.ok(before.equals(readFileSync(file)));
});

test("how to read a WeChat item: a read-only query that runs as written", () => {
	const file = writeMsgDb(join(tmp(), "msg.db"), [{ chatId: "wxid_maple", id: 1, chat: "Maple", sender: "Maple", at: Date.now(), text: "lunch?" }]);
	const how = adapters.wechat.howToRead({ kind: "wechat", id: "wxid_maple", name: "WeChat: Maple", file }, ["1"]);
	const cmd = how.match(/`([^`]+)`/)[1], sql = cmd.match(/"([^"]+)"$/)[1];
	assert.ok(cmd.startsWith(`sqlite3 -readonly '${file}' `));
	const d = new DatabaseSync(file, { readOnly: true });
	assert.deepEqual(d.prepare(sql).all().map(r => [r.sender, r.text]), [["Maple", "lunch?"]]); d.close();
});

/** The real daemon, in a scratch home, with a stub `pi` that keeps the prompt and answers `reply`. */
function scratch(sources) {
	const home = tmp(), data = join(home, "4u"), bin = join(home, "bin"), prompt = join(home, "prompt.txt");
	mkdirSync(join(home, ".phi"), { recursive: true }); mkdirSync(bin); mkdirSync(data);
	writeFileSync(join(home, ".phi", "config.json"), JSON.stringify({ foryou: { me: "brook", sources } }));
	writeFileSync(join(bin, "pi"), `#!/bin/sh\ncat > "${prompt}"\necho '{}'\n`, { mode: 0o755 });
	for (const c of ["curl", "security", "defaults", "ioreg", "lark-cli", "open"]) writeFileSync(join(bin, c), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const run = () => {
		writeFileSync(prompt, "");
		const r = spawnSync(process.execPath, [new URL("../../plugins/foryou/daemon.ts", import.meta.url).pathname, "--once"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: home, PHI_HOME: join(home, ".phi"), PHI_HOME_OVERRIDE: home, PHI_PROACTIVE_DIR: data, PATH: `${bin}:${process.env.PATH}` } });
		assert.equal(r.status, 0, r.stderr);
		return readFileSync(prompt, "utf8");
	};
	const db = f => { const d = new DatabaseSync(join(data, "foryou.db")); try { return f(d); } finally { d.close(); } };
	return { run, db, log: () => { const f = join(data, "daemon.log"); return existsSync(f) ? readFileSync(f, "utf8") : ""; } };
}

test("the first round after the gap takes the last day at most, not everything since the old cursor; then only what is new", () => {
	const now = Date.now(), file = join(tmp(), "msg.db"), maple = { chatId: "wxid_maple", chat: "Maple", sender: "Maple" }, birch = { chatId: "wxid_birch", chat: "Birch", sender: "Birch" };
	writeMsgDb(file, [
		{ ...maple, id: 1, at: now - 10 * DAY, text: "seen before the gap" },
		...Array.from({ length: 60 }, (_, i) => ({ ...maple, id: 2 + i, at: now - 9 * DAY + i * HOUR, text: `gap message ${i}` })),
		{ ...maple, id: 70, at: now - 2 * HOUR, text: "from this morning" },
		{ ...birch, id: 1, at: now - 10 * DAY, text: "seen too" }, { ...birch, id: 2, at: now - 30 * HOUR, text: "over a day old" },
	]);
	const s = scratch([all(file)]);
	s.run(); // creates the store; then put the cursors where they stood on the day the reads stopped
	s.db(d => { d.exec("DELETE FROM sources; DELETE FROM meta WHERE k='wechat_from'");
		const put = d.prepare("INSERT INTO sources(source_key,name,cursor_id,cursor_time) VALUES(?,?,?,?)");
		put.run("wechat:wxid_maple", "WeChat: Maple", "1", localTime(now - 10 * DAY)); put.run("wechat:wxid_birch", "WeChat: Birch", "1", null); });
	const fresh = p => p.split("New messages:").at(-1).split("## ").map(b => b.split("\nNew:\n").at(-1)).join("\n");
	const first = fresh(s.run());
	assert.match(first, /from this morning/);
	assert.doesNotMatch(first, /gap message|seen before|seen too|over a day old/);
	// msgsync runs hours behind: a chat 4u never saw arrives with a message older than the last round.
	writeMsgDb(file, [{ ...maple, id: 71, at: now, text: "brand new" }, { chatId: "wxid_cedar", chat: "Cedar", sender: "Cedar", id: 1, at: now - 3 * HOUR, text: "synced late" }]);
	const second = fresh(s.run());
	assert.match(second, /brand new/); assert.match(second, /synced late/);
	assert.doesNotMatch(second, /from this morning/);
	assert.equal(s.run(), "", "nothing new: no model call");
});

test("no msg.db: said once in the log, no file made, the other sources still run", () => {
	const dir = tmp(), file = join(dir, "msg.db");
	const s = scratch([all(file), { kind: "command", id: "c", name: "Other", always: true, command: `echo '[{"id":"1","time":"2026-01-01 10:00","sender":"Elm","text":"other source works"}]'` }]);
	assert.match(s.run(), /other source works/);
	assert.equal(s.log().split("\n").filter(l => /WeChat: .*msg\.db/.test(l)).length, 1, s.log());
	assert.equal(existsSync(file), false);
});

test("msg.db that stopped filling is a problem on 4u's health line, not silence", () => {
	const file = writeMsgDb(join(tmp(), "msg.db"), [{ chatId: "wxid_maple", id: 1, chat: "Maple", sender: "Maple", at: Date.now() - 20 * HOUR, text: "hi" }]);
	const s = scratch([all(file)]); s.run();
	assert.match(s.log(), /health: WeChat: newest message in msg\.db is 20 h old/);
	writeMsgDb(file, [{ chatId: "wxid_maple", id: 2, chat: "Maple", sender: "Maple", at: Date.now(), text: "hi" }]); s.run();
	assert.doesNotMatch(s.log().split("\n").filter(l => /health:/.test(l)).at(-1), /WeChat/, "gone once messages come in again");
});
