// @area chat @speed commit
// 2026-12-27, found by a random order of messages and restarts: a session in a folder with a name over 24 characters is on the
// board under the whole name at its first start and under the cut name at the next one. Mail not read by then stayed under the old name.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const root = process.env.PHI_CHAT_DIR = mkdtempSync(join(tmpdir(), "chat-follow-"));
for (const k of ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_PARENT_SESSION", "PHI_CHAT_OFF"]) delete process.env[k];
const chat = await import("../../plugins/chat/chat.ts");
const peer = (name, session, pid = process.pid) => ({ name, session, cwd: "/tmp/x", pid, at: Date.now(), status: "idle", doing: "" });
const long = "a-folder-name-that-is-over-24", short = chat.boardName(long);

test("a session that comes back under another name gets the mail of its old name, in order, and the old name forwards", () => {
	assert.notEqual(short, long);
	chat.join_(peer(long, "S"), () => {}, root).close();
	chat.send("tools", long, "one", root); chat.send("tools", long, "two", root);
	const got = [], room = chat.join_(peer(short, "S"), n => got.push(n.text), root);
	assert.deepEqual(got, ["one", "two"]);
	assert.equal(chat.find(long, root), short);
	room.close();
});

test("the mail of another session, or of the same session live in another process, is left alone", () => {
	chat.join_(peer("other", "T"), () => {}, root).close();
	const live = chat.join_(peer("twin", "U", process.ppid), () => {}, root); live.pause();
	chat.send("tools", "other", "for T", root); chat.send("tools", "twin", "for the live one", root);
	const got = [], room = chat.join_(peer("new", "U"), n => got.push(n.text), root);
	assert.deepEqual(got, []);
	room.close();
});
