// @area 4u @speed commit
// @passes-on-base 12-05 B v2: only tests of removed code (card prefill, trackTurn, fetch streak, card fields) were deleted
import { fyItems, fyClose } from "../helpers/fy-db.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { expandForYou, forYouSuggestions, withForYou } from "../../plugins/foryou/foryou-mention.ts";
import { readPending } from "../../plugins/foryou/proactive-store.ts";
import { parseInbox } from "../../plugins/foryou/proactive.ts";

const item = { id: "251a4abe", at: "2026-10-06T08:21:22Z", title: "Noel 提醒核对回测设置", why: "W", action: "A", refs: [], source: "Decision Model", sourceKey: "feishu:c", howToRead: "HOW", status: "pending" };
const inboxDir = () => { const d = mkdtempSync(join(tmpdir(), "phi-foryou-")); writeFileSync(join(d, "inbox.jsonl"), JSON.stringify(item) + "\n"); return d; };

test("@ suggests pending items by id, title, or 'foryou'", () => {
	for (const p of ["@", "@for", "@foryou:", "@251", "@Noel"]) assert.equal(forYouSuggestions(p, [item])[0]?.value, "@foryou:251a4abe", p);
	assert.deepEqual(forYouSuggestions("@src/", [item]), []);
	assert.deepEqual(forYouSuggestions("hello", [item]), []);
});

test("real pi-tui provider: items appear above files and complete into a mention", async () => {
	const provider = withForYou(new CombinedAutocompleteProvider([], process.cwd(), null), () => [item]);
	const lines = ["look at @noe"];
	const s = await provider.getSuggestions(lines, 0, lines[0].length, { signal: new AbortController().signal });
	assert.equal(s.items[0].value, "@foryou:251a4abe");
	const done = provider.applyCompletion(lines, 0, lines[0].length, s.items[0], s.prefix);
	assert.equal(done.lines[0], "look at @foryou:251a4abe ");
});

test("submitting a mention expands the task and moves the loop to \"on it\" everywhere", () => {
	const dir = inboxDir();
	const out = expandForYou("please @foryou:251a4abe now", "sess-1", dir);
	assert.match(out, /Noel 提醒核对回测设置/); assert.match(out, /may go out directly[\s\S]*new recipient/);
	assert.deepEqual(readPending(dir), []);
	const [it] = fyItems(dir);
	assert.equal(it.status, "onit", "@ means \"on it\", not done"); assert.equal(it.session, "sess-1");
	assert.match(expandForYou("again @foryou:251a4abe", "s", dir), /Picked up again; earlier work is in Pi session sess-1/);
	fyClose(dir, "251a4abe");
	assert.equal(expandForYou("x @foryou:251a4abe", "s", dir), "x @foryou:251a4abe", "closed ids stay as typed");
});
