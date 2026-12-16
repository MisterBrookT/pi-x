// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10: "4u item only have two status: comment (select, add to input box, discuss/do) and drop." "simple is greatest".
// One tool `foryou`: add(text, source, refs?), update(id, text), remove(id, why), list. (The old `loops` alias went with the 4u session, 12-14.)
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { getItem } from "../../plugins/foryou/db.ts";
import { addItem, updateItem, removeItem, listItems } from "../../plugins/foryou/items.ts";

const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-flat-")); return d; };
const startDirect = async (handlers, ctx, text) => {
	for (const h of handlers.input ?? []) await h({ text, source: "interactive" }, ctx);
	for (const h of handlers.before_agent_start ?? []) await h({ messageType: "user", prompt: text }, ctx);
};
const tools = d => {
	const t = {}, handlers = {}; const ctx = { isIdle: () => true };
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {}, getActiveTools: () => [], setActiveTools() {}, on: (e, h) => { (handlers[e] ??= []).push(h); }, getSessionName: () => "4u" };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	const run = async (name, p) => {
		if (p.action === "add") await startDirect(handlers, ctx, p.text);
		return (await t[name].execute("x", p, undefined, undefined, ctx)).content[0].text;
	};
	return { t, run };
};

test("add: text + source (+refs) puts one row on the list", () => {
	const d = dir(), it = addItem({ text: "Parker: reply about the demo", source: "WeChat: Parker", refs: ["m1"] }, d, undefined, { kind: "direct-prompt" });
	assert.ok(it?.id);
	assert.deepEqual(listItems(d).map(i => [i.id, i.text, i.source]), [[it.id, "Parker: reply about the demo", "WeChat: Parker"]]);
	assert.equal(addItem({ text: " ", source: "x" }, d, undefined, { kind: "direct-prompt" }), undefined, "empty text refused");
});

test("update: new text replaces the row's text", () => {
	const d = dir(), it = addItem({ text: "old", source: "Pi" }, d, undefined, { kind: "direct-prompt" });
	assert.equal(updateItem(it.id, "Draft ready: 'Thanks, Friday works'", d), true);
	assert.equal(listItems(d)[0].text, "Draft ready: 'Thanks, Friday works'");
	assert.equal(updateItem("nope", "x", d), false);
});

test("remove: id + why takes the row off (logged, never erased)", () => {
	const d = dir(), it = addItem({ text: "t", source: "Pi" }, d, undefined, { kind: "direct-prompt" });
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

// brook 11-27 (via learn): any session lists, adds and updates 4u items directly (same foryou.db, no messaging 4u).
// The tool is active in every session; an add records the session as `by` and uses its name when no source is given.
test("foryou tool is active in every session; an add records the adding session", async () => {
	const d = dir(), t = {}, handlers = {}; let active = ["read"];
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {},
		getActiveTools: () => active, setActiveTools: a => { active = a; }, on: (e, h) => { (handlers[e] ??= []).push(h); }, getSessionName: () => "learn" };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	const ctx = { sessionManager: { getSessionId: () => "some-other-session", getSessionName: () => "learn" }, ui: { setWidget() {}, notify() {}, setStatus() {}, onTerminalInput: () => () => {} }, hasUI: false, isIdle: () => true };
	for (const h of handlers.session_start ?? []) await h({}, ctx);
	assert.ok(active.includes("foryou"), "foryou is active in every session");
	assert.ok(!active.includes("loops"), "the old loops alias is gone (12-14)");
	await startDirect(handlers, ctx, "Add Flyleaf to read later");
	const out = (await t.foryou.execute("x", { action: "add", text: "Read later: Flyleaf review" }, undefined, undefined, ctx)).content[0].text;
	const id = /Added (\w+)/.exec(out)[1];
	assert.equal(getItem(id, d).source, "learn");
	assert.equal(getItem(id, d).extra.by, "learn");
	assert.deepEqual(listItems(d).map(i => i.text), ["Read later: Flyleaf review"], "on brook's list, not the backlog");
});
