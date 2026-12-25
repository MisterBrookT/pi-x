// @area 4u @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { adapters, parseGmail } from "../../plugins/foryou/proactive-sources.ts";

test("gmail and wechat adapters are registered", () => {
	for (const k of ["gmail", "wechat", "wechat-all"]) assert.ok(adapters[k], k);
});

test("parseGmail: oldest first, sender name, subject in text", () => {
	const hdr = (from, subject) => ({ headers: [{ name: "From", value: from }, { name: "Subject", value: subject }] });
	const m = parseGmail([
		{ id: "b", internalDate: "2000", snippet: "Please fill the form by Friday", payload: hdr('"Office" <o@x.edu>', "Action required: form") },
		{ id: "a", internalDate: "1000", snippet: "hi", payload: hdr("a@x.com", "Old") },
	]);
	assert.deepEqual(m.map(x => x.id), ["a", "b"]);
	assert.equal(m[1].sender, "Office");
	assert.match(m[1].text, /^Subject: Action required: form\nPlease fill/);
});

