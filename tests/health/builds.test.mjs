// @area health @speed commit
// brook 2026-12-21 (root-causes item 3, "A red build is loud"): "A PR red or blocked for 15 min, or a release the check
// refused, sends one chat line to the owning session and its lead, once per state change ... A PR with no known owner
// goes to the area's meta." The base's wait.mjs scanBuilds decides states; this side routes and stores. Scan and alert injected.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
process.env.PHI_HOME = mkdtempSync("/tmp/phi-builds-");
const { buildsRun, recipients, STATE, REFUSAL } = await import("../../plugins/health/builds.ts");
const { kvGet, kvSet } = await import("../../plugins/core/phidb.ts");

const route = async id => id === "s1" ? { name: "dev-loop", lead: "phi" } : {};

test("an owned alert goes to the owner and its lead; an unowned one to the area meta", async () => {
	assert.deepEqual(await recipients({ repo: "MisterBrookT/phi", owner: "s1", kind: "red", text: "x" }, route), ["dev-loop", "phi"]);
	assert.deepEqual(await recipients({ repo: "MisterBrookT/phi-personal", owner: "gone", kind: "red", text: "x" }, route), ["tools"]);
	assert.deepEqual(await recipients({ repo: "MisterBrookT/phi", kind: "red", text: "x" }, route), ["tools"]);
});

test("a build alert is one line; a failed delivery throws so the scan does not mark it sent", async () => {
	const { makeNotify } = await import("../../plugins/health/builds.ts");
	const got = [];
	await makeNotify(async r => { got.push(r.text); }, route)({ repo: "r", owner: "s1", kind: "red", text: "a\n  b" });
	assert.deepEqual(got, ["a b", "a b"]);
	await assert.rejects(makeNotify(async () => { throw new Error("no"); }, route)({ repo: "r", kind: "red", text: "x" }));
});

test("the scan gets repos, previous state and refusal; its state is stored; a new refusal scans at once", async () => {
	const calls = [], sent = [];
	const scan = async o => { calls.push(o); await o.notify({ repo: "MisterBrookT/phi", number: 7, owner: "s1", kind: "red", text: "test failed: x", run: "r1" }); return { n: calls.length }; };
	const deliver = async r => { sent.push(r); };
	assert.equal(await buildsRun({ now: 1_000_000, scan, deliver, route, repos: ["MisterBrookT/phi"] }), true);
	assert.deepEqual(calls[0].repos, ["MisterBrookT/phi"]);
	assert.equal(calls[0].refusal, null);
	assert.deepEqual(kvGet(STATE, null), { n: 1 });
	assert.deepEqual(sent.map(s => [s.to, s.key, s.run]), [["dev-loop", "build:MisterBrookT/phi#7:red", "r1"], ["phi", "build:MisterBrookT/phi#7:red", "r1"]]);
	assert.equal(await buildsRun({ now: 1_000_010, scan, deliver, route, repos: [] }), false, "throttled");
	kvSet(REFUSAL, { sha: "abc", why: "tests red", at: 5 });
	assert.equal(await buildsRun({ now: 1_000_020, scan, deliver, route, repos: [] }), true, "refusal skips the wait");
	assert.deepEqual(calls[1].previous, { n: 1 });
	assert.deepEqual(calls[1].refusal, { sha: "abc", why: "tests red", at: 5 });
	assert.equal(await buildsRun({ now: 1_000_030, scan, deliver, route, repos: [] }), false, "same refusal: no rescan");
});
