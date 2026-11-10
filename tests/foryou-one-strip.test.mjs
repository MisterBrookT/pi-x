// @area 4u @speed fast
// brook 11-10 ("#1 yes", Pix low-risk cuts): one 4u data path. During the 5 s drop/undo window the Mac hid dropped rows
// but the phone still showed them (foryou/index.ts:188 vs hub.ts:50). Both now read the same list; strip/order are gone.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addItem } from "../plugins/foryou/items.ts";
import { forYouHub, setPendingDrop, shownStrip } from "../plugins/foryou/hub.ts";

const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-one-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), ""); return d; };

test("a row pending drop is hidden on the phone too, and comes back on undo", async () => {
	const d = dir(), a = addItem({ text: "Parker: demo", source: "WeChat: Parker" }, d), b = addItem({ text: "Chen: invoice", source: "Feishu: Chen" }, d);
	const hub = forYouHub({ dir: d })({ publish() {}, notify() {}, liveSessions: () => [], queue: () => false, refreshSession() {} });
	try {
		const phone = async () => (await hub.route("GET", "/api/foryou", async () => ({}))).body;
		assert.equal((await phone()).macStrip.count, 2);
		setPendingDrop([a.id], d);
		const p = await phone();
		assert.deepEqual(p.macStrip.rows.map(r => r.id), [b.id], "phone hides the pending drop like the Mac");
		assert.deepEqual(shownStrip(d), p.macStrip, "Mac and phone read the same list");
		assert.equal(p.strip, undefined, "unused strip field removed");
		assert.equal(p.order, undefined, "unused order field removed");
		setPendingDrop([], d);
		assert.equal((await phone()).macStrip.count, 2, "undo brings it back");
	} finally { hub.close?.(); }
});

test("the 4u badge has one source: the foryou strip count", () => {
	const web = readFileSync(new URL("../plugins/remote/remote-web.ts", import.meta.url), "utf8");
	const badge = web.match(/function fyBadge\(\)\{const n=([^;]*);/)[1];
	assert.doesNotMatch(badge, /scr\('foryou'\)/, "no second count source");
	assert.match(badge, /forYou\.macStrip\?\.count/);
});
