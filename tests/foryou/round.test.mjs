// @area 4u @speed commit
// brook 11-20 (2026-11-20): "Model-decided expiry: add `expires` to items ... the model decides ... default when unsure
// = 1 h after the last message for chat-made items. The daemon closes items whose expires passed with closed_why
// 'expired' ... Items made by brook/sessions never auto-expire. Tunable prompt: ~/.phi/proactive/prompt.md (hand-edited;
// placeholders) ... seed file created if missing. Read each round. Store a prompt hash in rounds. Memory: each open item
// with its age, expires, and its last ~3 messages; brook's last ~30 closed items with closed_why and title."
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = () => mkdtempSync(join(tmpdir(), "fyexp-"));
const db = await import("../../plugins/foryou/db.ts");
const round = await import("../../plugins/foryou/round.ts");

test("expires: model value kept, default 1 h after the last message, brook items never expire; expireItems closes as 'expired'", () => {
	const dir = tmp();
	const batches = [{ source: "WeChat: A", sourceKey: "wechat:a", fresh: [{ id: "m1", time: "2026-11-20T02:00:00.000Z", sender: "A", text: "room 507" }], context: [] },
		{ source: "Feishu: B", sourceKey: "feishu:b", fresh: [{ id: "m2", time: "2026-11-20T02:00:00.000Z", sender: "B", text: "paper due Fri" }], context: [] }];
	const v = round.parseRound(JSON.stringify({ add: [{ title: "where to go", source_key: "wechat:a", msg_ids: ["m1"] }, { title: "paper", source_key: "feishu:b", msg_ids: ["m2"], expires: "" }], merge: [], update: [], close: [] }));
	round.applyRound(v, batches, db.startRound(dir), dir);
	const mine = db.insertItem({ title: "brook's own todo", source: "4u chat" }, dir, { kind: "direct-prompt" });
	const byKey = Object.fromEntries(db.openItems(dir).map(i => [i.source_key || "me", i]));
	assert.equal(byKey["wechat:a"].expires, "2026-11-20T03:00:00.000Z");
	assert.equal(byKey["feishu:b"].expires, "");
	assert.equal(mine.expires, "");
	assert.deepEqual(db.expireItems(dir, "2026-11-20T04:00:00.000Z"), [byKey["wechat:a"].id]);
	assert.equal(db.getItem(byKey["wechat:a"].id, dir).closed_why, "expired");
	assert.equal(db.openItems(dir).length, 2);
	// update can move the expiry
	const u = round.parseRound(JSON.stringify({ add: [], merge: [], update: [{ item_id: byKey["feishu:b"].id, expires: "2026-11-21T10:00:00Z" }], close: [] }));
	round.applyRound(u, [], db.startRound(dir), dir);
	assert.equal(db.getItem(byKey["feishu:b"].id, dir).expires, "2026-11-21T10:00:00.000Z");
	db.closeDb(dir);
});

test("prompt.md: seeded with the default when missing, read as the template, hash stored in rounds", () => {
	const dir = tmp();
	const t = round.readPromptTemplate(dir);
	assert.ok(existsSync(join(dir, "prompt.md")));
	assert.equal(t, round.DEFAULT_PROMPT);
	writeFileSync(join(dir, "prompt.md"), "ME={{me}} NOW={{now}} OPEN={{open}} HIST={{history}} MSG={{messages}}");
	const t2 = round.readPromptTemplate(dir);
	assert.notEqual(round.promptHash(t2), round.promptHash(t));
	const p = round.roundPrompt({ me: "brook", memory: "", batches: [], open: [], now: "N", template: t2 });
	assert.ok(p.startsWith("ME=brook NOW=N OPEN=(none) HIST=(none) MSG="));
	assert.match(p, /fresh message from a person that asks brook/);
	const rid = db.startRound(dir);
	db.setRoundTrace(rid, { prompt: p, raw: "{}", promptHash: round.promptHash(t2) }, dir);
	assert.equal(db.db(dir).prepare("SELECT prompt_hash FROM rounds WHERE id=?").get(rid).prompt_hash, round.promptHash(t2));
	db.closeDb(dir);
});

test("memory in the prompt: open items with age, expires, last 3 messages; recent closes with closed_why", () => {
	const dir = tmp();
	const it = db.insertItem({ title: "asks for CSV", source: "WeChat: K", sourceKey: "wechat:k", who: "K", created: "2026-11-20T00:00:00.000Z", expires: "2026-11-20T05:00:00.000Z" }, dir, { kind: "direct-prompt" });
	db.saveMessages([1, 2, 3, 4].map(n => ({ id: `k${n}`, source: "WeChat: K", sourceKey: "wechat:k", time: `2026-11-20 0${n}:00`, sender: "K", text: `msg ${n}`, verdict: "pass", itemId: it.id })), 1, dir);
	const x = db.insertItem({ title: "group asks for notes", source: "WeChat: G", sourceKey: "wechat:g" }, dir, { kind: "direct-prompt" });
	db.closeItem(x.id, "brook: not mine", dir);
	const p = round.roundPrompt({ me: "brook", memory: "", batches: [], open: db.openItems(dir), now: "N", nowMs: Date.parse("2026-11-20T02:00:00.000Z"),
		closed: db.recentClosed(30, dir), lastMsgs: id => db.itemMessages(id, 3, dir) });
	assert.match(p, /asks for CSV \(age 2 h, expires 2026-11-20T05:00:00.000Z\)/);
	assert.match(p, /msg 2[\s\S]*msg 3[\s\S]*msg 4/); assert.doesNotMatch(p, /msg 1/);
	assert.match(p, /\[brook: not mine\] group asks for notes/);
	db.closeDb(dir);
});

test("the default prompt holds no situation-specific rule (no classroom, room, directions keywords)", () => {
	assert.doesNotMatch(round.DEFAULT_PROMPT, /classroom|教室|room \d|directions|讨论要点/i);
	const src = readFileSync(new URL("../../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.match(src, /readPromptTemplate/); assert.match(src, /expireItems/);
});
