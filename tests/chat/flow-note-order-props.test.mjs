// @area chat @speed commit
// @passes-on-base property over behaviour already fixed (3ecf5523); it guards the class
// brook 2026-12-09 (refactor phase 4): bug class "ordering of delivered messages": two chat notes sent in the same
// millisecond came out swapped (3ecf5523). Property: any burst of notes to one inbox drains in the order sent.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";
import { send } from "../../plugins/chat/chat.ts";

test("notes to one inbox are read back (file-name order) in the order sent", () => {
	check(fc.property(fc.array(fc.string({ maxLength: 6 }), { minLength: 1, maxLength: 25 }), texts => {
		const root = mkdtempSync(join(tmpdir(), "chat-order-"));
		const ids = texts.map(t => send("a", "b", t, root).id);
		const inbox = join(root, "b", "inbox");
		const got = readdirSync(inbox).filter(f => f.endsWith(".json")).sort().map(f => JSON.parse(readFileSync(join(inbox, f), "utf8")).id);
		assert.deepEqual(got, ids);
	}), 60);
});
