// @area 4u @speed pr
// @passes-on-base date fix only (a new person gets the round day; the base fails only after 12-01)
// brook 2026-12-01: "Build a People store: table people in ~/.phi/proactive/foryou.db: id, name, aliases (other names,
// Feishu/WeChat ids, for matching), background (short profile, 1-3 sentences), last_at + last_note (last connection),
// updated_at. Expect 1000+ rows: index name/aliases. No approval step: 4u writes people directly ('no need to agree by
// me'). 4u updates last_at/last_note automatically when it handles a message from a known person (match by Feishu/WeChat
// id first, then name/alias), and adds a new person when someone new matters. The filter prompt's person context reads
// from the table. The foryou tool's remember target=person writes to the table. Migrate: condense people.md into rows."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as P from "../../plugins/foryou/people.ts";
import { db } from "../../plugins/foryou/db.ts";
import { applyRound } from "../../plugins/foryou/round.ts";
import { filterPrompt } from "../../plugins/foryou/forward.ts";
import { memoryForPrompt } from "../../plugins/foryou/proactive-memory.ts";
import register from "../../plugins/foryou/index.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "fy-people-"));

test("CRUD: add, update, rename, find, remove; a second add of the same name or alias updates instead", () => {
	const d = tmp();
	const k = P.addPerson({ name: "Noel", aliases: ["徐涛", "ou_00000000000000000000000000000001"], background: "Kestrel teammate." }, d);
	assert.equal(k.name, "Noel"); assert.deepEqual(k.aliases, ["徐涛", "ou_00000000000000000000000000000001"]); assert.ok(k.updated_at);
	P.addPerson({ name: "徐涛", aliases: ["Ouyang"] }, d);
	assert.equal(P.listPeople(d).length, 1, "same person by alias");
	assert.deepEqual(P.getPerson("Noel", d).aliases, ["徐涛", "ou_00000000000000000000000000000001", "Ouyang"]);
	P.updatePerson("Ouyang", { background: "Builds the C-side News Copilot." }, d);
	assert.equal(P.getPerson("Noel", d).background, "Builds the C-side News Copilot.");
	assert.equal(P.updatePerson("Noel", { name: "Noel O" }, d).name, "Noel O");
	assert.deepEqual(P.findPeople("copilot", d).map(p => p.name), ["Noel O"]);
	assert.deepEqual(P.findPeople("高峰64", d).map(p => p.name), ["Noel O"]);
	assert.deepEqual(P.findPeople("50%", d), []);
	assert.equal(P.removePerson("Noel O", d), true);
	assert.equal(P.removePerson("Noel O", d), false);
	assert.equal(P.getPerson("徐涛", d), undefined, "aliases go with the row");
	assert.equal(P.addPerson({ name: "  " }, d), undefined);
});

test("indexes: name and alias lookups use an index (1000+ rows)", () => {
	const d = tmp();
	db(d).exec("BEGIN"); // one transaction: 1200 fsyncs took 9 s on the CI disk (brook 12-08)
	for (let i = 0; i < 1200; i++) P.addPerson({ name: `P${i}`, aliases: [`wxid_p${i}xx`] }, d);
	db(d).exec("COMMIT");
	const plan = sql => db(d).prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map(r => r.detail).join(" ");
	assert.match(plan("SELECT * FROM people WHERE name='P5' COLLATE NOCASE"), /USING INDEX people_name/);
	assert.match(plan("SELECT person_id FROM people_alias WHERE alias='wxid_p5xx'"), /USING (COVERING )?INDEX/);
	assert.equal(P.matchPerson({ ids: ["wxid_p1199xx"] }, d).name, "P1199");
});

test("matching: Feishu/WeChat id first, then exact name or alias, then a known name inside a display name", () => {
	const d = tmp();
	P.addPerson({ name: "刘洋53", aliases: ["wxid_person26"] }, d);
	P.addPerson({ name: "Quinn", aliases: ["马超"] }, d);
	assert.equal(P.matchPerson({ ids: ["wxid_person26"], names: ["Quinn"] }, d).name, "刘洋53", "the id wins over the name");
	assert.equal(P.matchPerson({ names: ["马超"] }, d).name, "Quinn");
	assert.equal(P.matchPerson({ names: ["陈静"] }, d).name, "刘洋53");
	assert.equal(P.matchPerson({ ids: ["wxid_person28"], names: ["鲨鱼 212"] }, d), undefined);
	assert.equal(P.personForSource({ id: "wxid_person26", name: "WeChat: 鲨鱼 212", chat: "private" }, d).name, "刘洋53", "renamed chat, same id");
	assert.equal(P.personForSource({ id: "oc_group", name: "Feishu: 刘洋53 fans", chat: "group" }, d), undefined, "a group is not one person");
});

test("a round updates last_at/last_note of known people and adds someone new who needs brook", () => {
	const d = tmp();
	P.addPerson({ name: "刘洋53", aliases: ["wxid_person26"], last_at: "2026-10-28", last_note: "old" }, d);
	P.addPerson({ name: "Quinn", aliases: ["马超"] }, d);
	const batches = [
		{ source: "WeChat: 鲨鱼 212", sourceKey: "wechat:wxid_person26", chat: "private", fresh: [{ id: "1", time: "2026-12-01 18:47", sender: "鲨鱼 212", text: "帮我看看论文的措辞" }], context: [] },
		{ source: "Feishu: Kestrel", sourceKey: "feishu:oc_kestrel", chat: "group", fresh: [{ id: "2", time: "2026-12-01T03:00:00Z", sender: "马超", text: "case list ready" }, { id: "3", time: "2026-12-01T03:01:00Z", sender: "王小明", text: "ok" }], context: [] },
		{ source: "WeChat: Parker", sourceKey: "wechat:wxid_person99", chat: "private", fresh: [{ id: "4", time: "2026-12-01 09:00", sender: "Parker", text: "can you review my eval plan today?" }], context: [] },
	];
	const v = { add: [{ title: "review her eval plan", source_key: "wechat:wxid_person99", who: "Parker", msg_ids: ["4"] }], merge: [], update: [], close: [], lines: [] };
	applyRound(v, batches, 1, d);
	const long = P.getPerson("刘洋53", d), Quinn = P.getPerson("Quinn", d), Reese = P.getPerson("Parker", d);
	assert.equal(long.last_at, "2026-12-01"); assert.equal(long.last_note, "WeChat: 帮我看看论文的措辞");
	assert.equal(Quinn.last_at, "2026-12-01"); assert.equal(Quinn.last_note, "Feishu: case list ready");
	assert.ok(Reese, "someone new who needs brook becomes a person");
	assert.deepEqual(Reese.aliases, ["wxid_person99"], "with the private chat id, for id matching next time");
	assert.ok(["2026-12-01", new Date().toISOString().slice(0, 10)].includes(Reese.last_at), Reese.last_at); // a new person gets the round day (was hard-coded; red on main from 12-02 UTC)
	assert.equal(P.getPerson("王小明", d), undefined, "brook himself is never a person");
	applyRound(v, batches, 2, d);
	assert.equal(P.listPeople(d).length, 3, "no duplicate on the next round");
});

test("the filter prompt's person context and the judge's memory read the people table", () => {
	const d = tmp();
	P.addPerson({ name: "刘洋53", aliases: ["wxid_person26"], background: "One of brook's best friends. Personal chats: never a work card; brook handles them himself." }, d);
	const src = { kind: "wechat", id: "wxid_person26", name: "WeChat: 鲨鱼 212", chat: "private" };
	const msgs = [{ id: "1", time: "2026-12-01 18:47", sender: "鲨鱼 212", text: "帮我看看" }];
	const p = filterPrompt({ me: "brook", source: src, context: [], fresh: msgs, memory: "", lines: "", dir: d });
	assert.match(p, /This chat is with[^\n]*\n刘洋53 \(also wxid_person26\): One of brook's best friends/);
	assert.doesNotMatch(filterPrompt({ me: "brook", source: { ...src, id: "wxid_x", name: "WeChat: x" }, context: [], fresh: msgs, memory: "", lines: "", dir: d }), /This chat is with/);
	assert.match(memoryForPrompt(d, { msgs, source: src }), /## People\n- 刘洋53 .*best friends/);
	assert.doesNotMatch(memoryForPrompt(d, { msgs: [{ id: "2", time: "", sender: "x", text: "hi" }] }), /刘洋53/, "only people the messages touch");
});

test("foryou remember target=person writes the table at once: no Save / Don't save question", async () => {
	const d = tmp(), tools = {};
	const pi = { registerTool: x => { tools[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {}, getActiveTools: () => [], setActiveTools() {}, on() {}, getSessionName: () => "4u", events: { on() { return () => {}; }, emit() {} } };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	let asked = 0;
	const ctx = { hasUI: true, ui: { custom: async () => { asked++; return null; } } };
	const run = p => tools.foryou.execute("x", { action: "remember", ...p }, undefined, undefined, ctx).then(r => r.content[0].text);
	assert.match(await run({ target: "person", person: "Parker", add: ["Leads evals at Mango"], aliases: ["wxid_person99"] }), /^Saved person Parker/);
	assert.match(await run({ target: "person", person: "wxid_person99", add: ["Prefers short updates"] }), /^Saved person Parker/);
	assert.equal(asked, 0);
	const a = P.getPerson("Parker", d);
	assert.equal(a.background, "Leads evals at Mango. Prefers short updates.");
	assert.deepEqual(a.aliases, ["wxid_person99"]);
	await run({ target: "person", person: "Parker", remove: ["Prefers short updates."] });
	assert.equal(P.getPerson("Parker", d).background, "Leads evals at Mango.");
	assert.ok(!existsSync(join(d, "memory", "people.md")), "no file");
});

test("migration: the old people.md becomes rows: aliases incl. ids, last connection from the latest dated line", () => {
	const md = readFileSync(new URL("../fixtures/people-md-old.md", import.meta.url), "utf8");
	const list = P.parsePeopleMd(md, { Oak: { background: "Leads Mango.", last_note: "WeChat: asked for human-delivered work." } });
	assert.equal(list.length, 9);
	const by = Object.fromEntries(list.map(p => [p.name, p]));
	assert.deepEqual(by.Noel.aliases.sort(), ["Casey", "ou_00000000000000000000000000000001", "徐涛"].sort());
	assert.equal(by.Noel.last_at, "2026-11-05");
	assert.ok(by["魏然"].aliases.includes("Harper") && by["魏然"].aliases.includes("ou_00000000000000000000000000000004"));
	assert.ok(by["萧然"].aliases.includes("郑浩") && by["萧然"].aliases.includes("Blair"));
	assert.deepEqual(by["刘洋53"].aliases, ["wxid_person26"]);
	assert.equal(by.Oak.last_at, "2026-10-31"); assert.equal(by.Oak.background, "Leads Mango.");
	assert.equal(by["彭博"].last_at, "");
	const d = tmp();
	assert.deepEqual(P.importPeople(list, d), { added: 9, merged: 0 });
	assert.deepEqual(P.importPeople(list, d), { added: 0, merged: 9 }, "running it twice adds nothing");
	assert.equal(P.matchPerson({ ids: ["ou_00000000000000000000000000000001"] }, d).name, "Noel");
});
