// @area 4u @speed commit
// @passes-on-base brook 12-09 prepare for public: real people swapped for synthetic names; same behaviour checked
// brook 11-13 (~19:45), two things:
// 1. "i think the input box should add a little decoration for 4u item, so that it is very easy to see it. like
//    [the image chip] we do for image." A picked item sits in the input as a chip; 4u still receives the item.
// 2. A strip row that needed nothing from him: a close friend's WeChat 1:1 ("never a work card; brook handles them
//    himself") passed one minute after his own reply. (a) the person is matched by the chat's id (wxid), not the
//    display name she changed; (b) a WeChat 1:1 he is writing in himself raises no row, unless urgent.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHIP_MARK, chipExpand, chipItem, chipLabel } from "../../plugins/foryou/for-you-list.ts";
import { addPerson } from "../../plugins/foryou/people.ts";
import { createImageLabel } from "../../plugins/editor/smart-editor.ts";

const row = { id: "e9785e05", who: "鲨鱼 212", gist: "asks Brook to review paper wording", full: "鲨鱼 212 sent the paper Brook agreed to review.", source: "WeChat" };

test("chip: same shape as the image chip (mark, kind, two spaces, detail); who and gist; one line", () => {
	const chip = chipLabel(row), image = createImageLabel(3, "/nope.png");
	assert.equal(chip, "◈ 4u  鲨鱼 212  asks Brook to review paper wording");
	assert.match(image, /^\S \S+ \d+  \S/, "the image chip it copies");
	assert.match(chip, /^\S \S+  \S/);
	assert.ok(chip.startsWith(CHIP_MARK) && !chip.includes("\n"));
	assert.equal(chipLabel({ id: "c", who: "", gist: "Weekly review: 2 forwarded" }), "◈ 4u  Weekly review: 2 forwarded", "an item without a person");
	assert.ok([...chipLabel({ id: "l", who: "x".repeat(40), gist: "y".repeat(200) })].length <= 4 + 2 + 16 + 2 + 56, "never bigger than one short line");
});

test("chip: what 4u receives carries id, source, who and gist; his own text stays after it", () => {
	const sent = chipExpand(`${chipLabel(row)} tell her I'll read it tonight`, [row, { id: "other", who: "Rook", gist: "asks for the CSV" }]);
	assert.equal(sent, `${chipItem(row)} tell her I'll read it tonight`);
	for (const part of ["4u item e9785e05", "WeChat", "鲨鱼 212", "asks Brook to review paper wording", "sent the paper"]) assert.ok(sent.includes(part), part);
	assert.equal(chipExpand("plain words", [row]), "plain words");
	assert.equal(chipExpand("◈ 4u  someone  gone row", [row]), "◈ 4u  someone  gone row", "an item that is gone stays as typed");
	const two = [{ id: "a", who: "A", gist: "asks" }, { id: "b", who: "A", gist: "asks more" }];
	assert.equal(chipExpand(`${chipLabel(two[1])}\n${chipLabel(two[0])}\nboth`, two), `${chipItem(two[1])}\n${chipItem(two[0])}\nboth`, "a label that starts like another is not cut");
});

// brook 12-01: people are foryou.db rows (people.ts), matched by the chat id first.
const people = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-people-"));
	addPerson({ name: "阿虎", aliases: ["阿虎 212", "wxid_testfriend01"], background: "One of brook's best friends. Personal chats: never a work card; brook handles them himself." }, d);
	addPerson({ name: "Rook", background: "data sources" }, d);
	return d;
};
const src = { kind: "wechat", id: "wxid_testfriend01", name: "WeChat: 鲨鱼 212", chat: "private" };
const m = (id, time, sender, text = "hi") => ({ id, time, sender, text });

