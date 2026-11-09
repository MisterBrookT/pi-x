// @area 4u @speed fast
// brook 11-09: "tapping x on a 4u row must NOT send a '[decision] brook removed it...' message into the 4u chat". It closes
// silently and adds one line to ~/.pix/proactive/decisions.jsonl (time, loop id, title, source, action). The Saturday weekly
// review reads that log to tune the filter ("he keeps dropping X from Y, so stop forwarding it").
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tempKnobsHome } from "./helpers/knobs-file.mjs";

const fresh = () => { const d = mkdtempSync(join(tmpdir(), "fy-x-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), ""); return d; };
const log = d => { try { return readFileSync(join(d, "decisions.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

test("x on a loop card: closed, no chat note, one decisions.jsonl line", async t => {
	tempKnobsHome(t);
	const { createItem, answerCard, readItems } = await import("../plugins/foryou/proactive-store.ts");
	const d = fresh(), it = createItem({ title: "Oak Yang shares an image", why: "w", source: "Feishu: Kestrel", sourceKey: "feishu:kestrel" }, d);
	const r = answerCard(it.id, "no", { dir: d });
	assert.ok(r, "answered");
	assert.equal(r.note, undefined, "no [decision] message to the 4u chat");
	assert.equal(r.here, undefined, "no turn");
	const L = log(d);
	assert.equal(L.length, 1);
	assert.deepEqual({ id: L[0].id, title: L[0].title, source: L[0].source, sourceKey: L[0].sourceKey, action: L[0].action }, { id: it.id, title: "Oak Yang shares an image", source: "Feishu: Kestrel", sourceKey: "feishu:kestrel", action: "close" });
	assert.ok(!Number.isNaN(Date.parse(L[0].at)));
	void readItems;
});

test("x on a live ask: closed, no chat message, one decisions.jsonl line", async t => {
	tempKnobsHome(t);
	const { addLive, dropLive } = await import("../plugins/foryou/live-strip.ts");
	const d = fresh(), a = addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
	dropLive(a.id, d, Date.now(), true);
	const L = log(d);
	assert.equal(L.length, 1);
	assert.equal(L[0].sourceKey, "wechat:k"); assert.equal(L[0].action, "close"); assert.equal(L[0].id, a.id);
});

test("weekly review reads decisions.jsonl: 'he keeps closing X from Y'", async t => {
	tempKnobsHome(t);
	const { weekCard, weekClosed } = await import("../plugins/foryou/filter-review.ts");
	const d = fresh(), now = Date.now();
	const line = (k, s, days) => JSON.stringify({ at: new Date(now - days * 864e5).toISOString(), id: "x", title: "t", source: s, sourceKey: k, action: "close" });
	writeFileSync(join(d, "decisions.jsonl"), [line("wechat:k", "WeChat: Noel", 1), line("wechat:k", "WeChat: Noel", 2), line("wechat:k", "WeChat: Noel", 3), line("feishu:a", "Feishu: A", 1), line("feishu:old", "Feishu: Old", 10)].join("\n") + "\n");
	const c = weekClosed(d, now);
	assert.deepEqual(c.map(x => [x.sourceKey, x.closed]), [["wechat:k", 3], ["feishu:a", 1]], "last 7 days, most closed first");
	const card = weekCard([], [], c);
	assert.match(card.prepared, /WeChat: Noel: closed 3/);
});
