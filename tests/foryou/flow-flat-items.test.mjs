// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10: "4u item only have two status: comment (select, add to input box, discuss/do) and drop." "simple is greatest".
// One tool `foryou`: add(text, source, refs?), update(id, text), remove(id, why), list. Old `loops` stays one release as an alias.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { getItem } from "../../plugins/foryou/db.ts";
import { addItem, updateItem, removeItem, listItems } from "../../plugins/foryou/items.ts";

const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-flat-")); return d; };
const tools = d => {
	const t = {};
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {}, getActiveTools: () => [], setActiveTools() {}, on() {}, getSessionName: () => "4u" };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	const run = async (name, p) => (await t[name].execute("x", p, undefined, undefined, {})).content[0].text;
	return { t, run };
};

test("add: text + source (+refs) puts one row on the list", () => {
	const d = dir(), it = addItem({ text: "Parker: reply about the demo", source: "WeChat: Parker", refs: ["m1"] }, d);
	assert.ok(it?.id);
	assert.deepEqual(listItems(d).map(i => [i.id, i.text, i.source]), [[it.id, "Parker: reply about the demo", "WeChat: Parker"]]);
	assert.equal(addItem({ text: " ", source: "x" }, d), undefined, "empty text refused");
});

test("update: new text replaces the row's text", () => {
	const d = dir(), it = addItem({ text: "old", source: "Pi" }, d);
	assert.equal(updateItem(it.id, "Draft ready: 'Thanks, Friday works'", d), true);
	assert.equal(listItems(d)[0].text, "Draft ready: 'Thanks, Friday works'");
	assert.equal(updateItem("nope", "x", d), false);
});

test("remove: id + why takes the row off (logged, never erased)", () => {
	const d = dir(), it = addItem({ text: "t", source: "Pi" }, d);
	assert.equal(removeItem(it.id, "brook replied", d), true);
	assert.equal(listItems(d).length, 0);
	assert.match(getItem(it.id, d).closed_why, /brook replied/);
	assert.equal(removeItem(it.id, "again", d), false);
});

test("the foryou tool: add, update, remove, list (+ remember); no old fields", async () => {
	const d = dir(), { t, run } = tools(d);
	assert.ok(t.foryou, "foryou tool registered");
	const actions = t.foryou.parameters.properties.action.enum ?? t.foryou.parameters.properties.action.anyOf?.map(x => x.const);
	assert.deepEqual([...actions].sort(), ["add", "list", "remember", "remove", "update"]);
	for (const k of ["autonomy", "due", "avatar", "kind", "line", "choices", "button", "into", "merge", "join", "leave", "owner", "state"]) assert.ok(!(k in t.foryou.parameters.properties), `no ${k}`);
	assert.match(await run("foryou", { action: "add", text: "Chen Kai: timesheet", source: "Feishu" }), /Added \w+/);
	const id = listItems(d)[0].id;
	assert.match(await run("foryou", { action: "list" }), new RegExp(`${id}.*Chen Kai: timesheet`));
	assert.match(await run("foryou", { action: "update", id, text: "Chen Kai: timesheet, draft ready" }), /Updated/);
	assert.match(await run("foryou", { action: "remove", id, why: "sent" }), /Removed/);
	assert.equal(listItems(d).length, 0);
});

test("old loops tool, one release: create→add, note/prepared→update, done/drop/finished→remove; the rest politely errors", async () => {
	const d = dir(), { run } = tools(d);
	await run("loops", { action: "create", title: "Reply to Parker", why: "she asked", source: "WeChat" });
	const id = listItems(d)[0].id;
	assert.equal(listItems(d)[0].text, "Reply to Parker");
	await run("loops", { action: "note", id, text: "asked Kai" });
	assert.equal(listItems(d)[0].text, "asked Kai");
	await run("loops", { action: "prepared", id, text: "draft" });
	assert.equal(listItems(d)[0].text, "draft");
	for (const a of ["done", "drop", "finished"]) {
		const x = addItem({ text: a, source: "Pi" }, d);
		await run("loops", { action: a, id: x.id, text: "ok" });
		assert.ok(!listItems(d).some(i => i.id === x.id), a);
	}
	for (const a of ["choices", "next", "handoff", "line", "later", "remind"]) assert.match(await run("loops", { action: a, id }), /no longer|use the foryou tool/i, a);
});


// brook 11-27 (via learn): any session lists, adds and updates 4u items directly (same foryou.db, no messaging 4u).
// The tool is active in every session; an add records the session as `by` and uses its name when no source is given.
test("foryou tool is active in every session; an add records the adding session", async () => {
	const d = dir(), t = {}, handlers = {}; let active = ["read"];
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {},
		getActiveTools: () => active, setActiveTools: a => { active = a; }, on: (e, h) => { (handlers[e] ??= []).push(h); }, getSessionName: () => "learn" };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	const ctx = { sessionManager: { getSessionId: () => "some-other-session", getSessionName: () => "learn" }, ui: { setWidget() {}, notify() {}, setStatus() {}, onTerminalInput: () => () => {} }, hasUI: false, isIdle: () => true };
	for (const h of handlers.session_start ?? []) await h({}, ctx);
	assert.ok(active.includes("foryou"), "foryou is active outside the 4u session");
	assert.ok(!active.includes("loops"), "the old alias stays 4u's");
	const out = (await t.foryou.execute("x", { action: "add", text: "Read later: Flyleaf review" }, undefined, undefined, ctx)).content[0].text;
	const id = /Added (\w+)/.exec(out)[1];
	assert.equal(getItem(id, d).source, "learn");
	assert.equal(getItem(id, d).extra.by, "learn");
	assert.deepEqual(listItems(d).map(i => i.text), ["Read later: Flyleaf review"], "on brook's list, not the backlog");
});
