// @area 4u @speed fast
// brook 11-10 ("#1 yes", Pix low-risk cuts): one 4u data path. During the 5 s drop/undo window the Mac hid dropped rows
// but the phone still showed them. brook 11-20: the undo window (pending-drop.json) is gone; both read the same list.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addItem } from "../../plugins/foryou/items.ts";


const dir = () => { const d = mkdtempSync(join(tmpdir(), "fy-one-")); mkdirSync(join(d, "memory")); writeFileSync(join(d, "inbox.jsonl"), ""); return d; };

test("the 4u badge has one source: the foryou strip count", async () => {
	const { remoteAppHtml: web } = await import("../../plugins/remote/web/remote-web.ts");
	const badge = web.match(/function fyBadge\(\)\{const n=([^;]*);/)[1];
	assert.doesNotMatch(badge, /scr\('foryou'\)/, "no second count source");
	assert.match(badge, /forYou\.macStrip\?\.count/);
});
