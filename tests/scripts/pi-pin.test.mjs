// @area tools @speed commit
// Rules (tools, 2026-12-26): pi-x keeps its test pin at the installed Pi by itself. Looked at once a day; one PR at a time; a red PR
// stays open and is told once; off unless switched on.
import test from "node:test";
import assert from "node:assert/strict";
import { lookPin } from "../../scripts/pi-pin.mjs";

const HOUR = 3_600_000;
function world(o = {}) {
	const w = { on: true, at: 1e12, pi: "1.12.0", pin: "1.12.0", prs: [], state: {}, asked: 0, opened: [], closed: [], told: [], ...o };
	w.look = () => lookPin({ enabled: () => w.on, now: () => w.at, installed: () => { w.asked++; return w.pi; }, pinned: () => w.pin, openPrs: () => w.prs, load: () => w.state, save: s => { w.state = s; }, log() {},
		open: (v, headRefName) => { if (w.fails) throw new Error("no network"); w.opened.push(v); const url = `pr${w.opened.length}`; w.prs = [...w.prs, { url, headRefName, statusCheckRollup: [] }]; return url; }, close: url => { w.closed.push(url); w.prs = w.prs.filter(p => p.url !== url); }, tell: async (_k, t) => { w.told.push(t); } });
	return w;
}

test("off: nothing is asked", async () => { const w = world({ on: false, pin: "1.10.0" }); assert.equal(await w.look(), "off"); assert.equal(w.asked, 0); });

test("in step: asked again only a day later", async () => {
	const w = world(); assert.equal(await w.look(), "in step"); w.at += 23 * HOUR; assert.equal(await w.look(), "not yet"); assert.equal(w.asked, 1);
	w.at += HOUR; w.pi = "1.13.0"; assert.equal(await w.look(), "opened"); assert.deepEqual(w.opened, ["1.13.0"]);
});

test("one PR at a time; red is told once and the PR stays", async () => {
	const w = world({ pin: "1.10.0" }); await w.look(); w.at += HOUR; assert.equal(await w.look(), "waiting");
	w.prs[0].statusCheckRollup = [{ name: "mac", conclusion: "FAILURE" }];
	for (let i = 0; i < 3; i++) { w.at += HOUR; await w.look(); }
	assert.equal(w.opened.length, 1); assert.equal(w.told.length, 1); assert.match(w.told[0], /Pi 1\.12\.0.*mac.*pr1 stays open/);
});

test("a PR that could not be opened is tried again an hour later, not at once", async () => {
	const w = world({ pin: "1.10.0", fails: true }); await assert.rejects(w.look(), /no network/); assert.equal(await w.look(), "not yet");
	w.at += HOUR; w.fails = false; assert.equal(await w.look(), "opened");
});

test("a newer Pi replaces the open PR; one closed by hand is not opened again the same day", async () => {
	const w = world({ pin: "1.10.0" }); await w.look(); w.pi = "1.13.0"; w.at += HOUR; assert.equal(await w.look(), "opened");
	assert.deepEqual([w.opened, w.closed, w.prs.map(p => p.url)], [["1.12.0", "1.13.0"], ["pr1"], ["pr2"]]);
	w.prs = []; w.at += HOUR; assert.equal(await w.look(), "closed by hand"); assert.equal(w.opened.length, 2);
	w.at += 24 * HOUR; assert.equal(await w.look(), "opened");
});
