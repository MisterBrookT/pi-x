// @area 4u @speed commit
// brook 11-20 (2026-11-20): "'lines' (categories of his work) decided by the model, not hard-coded. foryou.db: table
// lines(id, name, memory, status active|retired, created, merged_into); items.line and sources.line. Seed once: kestrel,
// phd, pix, personal. Round: the prompt shows active lines and each open item's line; the reply may set line on
// add/merge/update and do lines ops create / retire / merge / update_memory, applied mechanically; merge moves items; log
// line ops in the round row. Per item, the past closes shown prefer the same line. A line op shows on the strip as one
// quiet item (who '4u', 'new line: X'); x on it undoes the op and is recorded as feedback. Strip groups by line."
// Also: an empty reply is not a verdict (parse fails -> daemon asks once more); fenced / trailing-prose JSON parses.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = () => mkdtempSync(join(tmpdir(), "fylines-"));
const db = await import("../../plugins/foryou/db.ts");
const round = await import("../../plugins/foryou/round.ts");
const list = await import("../../plugins/foryou/for-you-list.ts");

const batch = (key, id, text = "hi") => ({ source: `WeChat: ${key}`, sourceKey: key, fresh: [{ id, time: "2026-11-20T02:00:00.000Z", sender: "A", text }], context: [] });

test("seed once: kestrel, phd, pix, personal; no rules", () => {
	const dir = tmp();
	assert.deepEqual(db.activeLines(dir).map(l => l.id).sort(), ["kestrel", "personal", "phd", "pix"]);
	db.retireLine("pix", "test", dir); db.closeDb(dir);
	assert.ok(!db.activeLines(dir).some(l => l.id === "pix"), "seed does not run again");
	db.closeDb(dir);
});

test("round: line on add, line ops applied and logged, quiet strip item, x undoes the op", () => {
	const dir = tmp();
	const v = round.parseRound(JSON.stringify({ add: [{ title: "review draft", source_key: "w:a", msg_ids: ["m1"], line: "Teaching" }],
		lines: [{ op: "create", name: "Teaching", memory: "TA work for the vis course" }, { op: "update_memory", id: "phd", memory: "lab with 周杰58" }, { op: "bogus" }] }));
	assert.equal(v.lines.length, 2);
	const rid = db.startRound(dir);
	const r = round.applyRound(v, [batch("w:a", "m1")], rid, dir);
	db.setRoundTrace(rid, { lines: r.lineOps }, dir);
	assert.deepEqual(r.lineOps.map(o => o.op), ["create", "update_memory"]);
	assert.equal(JSON.parse(db.db(dir).prepare("SELECT lines FROM rounds WHERE id=?").get(rid).lines).length, 2);
	const item = db.openItems(dir).find(i => i.title === "review draft");
	assert.equal(item.line, "teaching");
	assert.equal(db.sourceLine("w:a", dir), "teaching", "a source learns its line from its first item");
	const quiet = db.openItems(dir).filter(i => i.who === "4u");
	assert.deepEqual(quiet.map(i => i.title).sort(), ["line note: phd: lab with 周杰58", "new line: Teaching"]);
	// x on "new line" undoes the create; the close records it.
	const nl = quiet.find(i => i.title.startsWith("new line"));
	assert.ok(db.closeItem(nl.id, "brook ×", dir));
	assert.equal(db.getLine("teaching", dir), undefined);
	assert.equal(db.getItem(item.id, dir).line, "");
	assert.match(db.getItem(nl.id, dir).closed_why, /undid line op/);
	// x on the memory note restores the old memory
	db.closeItem(quiet.find(i => i.title.startsWith("line note")).id, "brook ×", dir);
	assert.equal(db.getLine("phd", dir).memory, "");
	db.closeDb(dir);
});

test("merge moves items; x undoes it; expiry of the quiet item is not an undo", () => {
	const dir = tmp();
	const a = db.insertItem({ title: "x", source: "s", sourceKey: "k", who: "A", line: "pix" }, dir);
	const r = round.applyRound(round.parseRound(JSON.stringify({ lines: [{ op: "merge", from: "pix", into: "kestrel" }] })), [], db.startRound(dir), dir);
	assert.equal(r.lineOps.length, 1);
	assert.equal(db.getItem(a.id, dir).line, "kestrel");
	assert.equal(db.getLine("pix", dir).merged_into, "kestrel");
	const q = db.openItems(dir).find(i => i.who === "4u");
	assert.equal(q.title, "line merged: pix into kestrel");
	assert.ok(q.expires, "quiet item goes by itself");
	db.closeItem(q.id, "brook ×", dir);
	assert.equal(db.getItem(a.id, dir).line, "pix");
	assert.equal(db.getLine("pix", dir).status, "active");
	// retire then expire: stays retired
	round.applyRound(round.parseRound(JSON.stringify({ lines: [{ op: "retire", id: "personal", why: "unused" }] })), [], db.startRound(dir), dir);
	const q2 = db.openItems(dir).find(i => i.who === "4u");
	db.closeItem(q2.id, "expired", dir);
	assert.equal(db.getLine("personal", dir).status, "retired");
	db.closeDb(dir);
});

test("prompt: lines with memory and counts, each open item's line, same-line closes first", () => {
	const dir = tmp();
	db.setLineMemory("phd", "lab work", dir);
	const o = db.insertItem({ title: "open phd", source: "s", sourceKey: "k", who: "A", line: "phd" }, dir);
	for (let n = 0; n < 35; n++) { const c = db.insertItem({ title: `kestrel close ${n}`, source: "s", sourceKey: "k2", line: "kestrel" }, dir); db.closeItem(c.id, "done", dir); }
	const old = db.insertItem({ title: "old phd close", source: "s", sourceKey: "k", line: "phd", created: "2026-01-01T00:00:00.000Z" }, dir);
	db.db(dir).prepare("UPDATE items SET status='done', closed='2026-01-02T00:00:00.000Z', closed_why='brook: not mine' WHERE id=?").run(old.id);
	const p = round.roundPrompt({ me: "brook", memory: "", batches: [], open: [o], now: "N", template: "L={{lines}}\nO={{open}}\nH={{history}}",
		lines: db.activeLines(dir), closed: db.recentClosed(30, dir), closedOfLine: l => db.recentClosed(5, dir, undefined, l) });
	assert.match(p, /- phd: phd \(1\/1\) lab work/);
	assert.match(p, new RegExp(`${o.id} \\[k\\] line phd`));
	assert.match(p, /H=- \[brook: not mine\] \(phd\) old phd close/);
	assert.ok(round.DEFAULT_PROMPT.includes("{{lines}}"));
	db.closeDb(dir);
});

test("parse: empty reply is no verdict; fenced and trailing-prose JSON parse", () => {
	assert.equal(round.parseRound(""), undefined);
	assert.equal(round.parseRound("   \n"), undefined);
	assert.deepEqual(round.parseRound("```json\n{\"close\":[{\"item_id\":\"a\",\"why\":\"done\"}]}\n```\nnote {x}").close, [{ item_id: "a", why: "done" }]);
	assert.equal(round.parseRound("{\"add\":[]} and also {not json}").add.length, 0);
});

test("strip groups rows by line, newest line first", () => {
	const rows = [{ id: "1", line: "a", at: 5 }, { id: "2", line: "b", at: 4 }, { id: "3", line: "a", at: 3 }, { id: "4", at: 2 }, { id: "5", line: "b", at: 1 }];
	assert.deepEqual(list.forYouOrder(rows).map(r => r.id), ["1", "3", "2", "5", "4"]);
});
