// @area tools @speed commit
// Rules (tools, 2026-12-25): with the setting on, a new commit of main goes live by itself; a commit is taken once, so going back
// stays back; one that fails keeps the old version, is tried twice, and its owner is told once.
import test from "node:test";
import assert from "node:assert/strict";
import { look } from "../../scripts/follow.mjs";

function world(o = {}) {
	const w = { on: true, live: "aaa", main: "aaa111", state: {}, tried: [], told: [], result: { code: 0, out: "[update] live" }, ...o };
	w.look = () => look({ enabled: () => w.on, live: () => w.live, newest: () => w.main, load: () => w.state, save: s => { w.state = s; }, log() {}, tell: async (_s, t) => { w.told.push(t); },
		update: sha => { w.tried.push(sha); if (w.result.code === 0) w.live = sha.slice(0, 3); return w.result; } });
	return w;
}

test("off, or nothing installed: main is not even asked", async () => {
	for (const o of [{ on: false }, { live: undefined }]) { const w = world({ ...o, main: "bbb111" }); await w.look(); assert.deepEqual([w.tried, w.state], [[], {}]); }
});

test("a new commit goes live once; going back stays back until main moves again", async () => {
	const w = world(); assert.equal(await w.look(), "up to date"); w.main = "bbb111"; assert.equal(await w.look(), "updated"); assert.equal(w.live, "bbb");
	w.live = "aaa"; assert.equal(await w.look(), "dealt with"); assert.equal(w.live, "aaa");
	w.main = "ccc111"; assert.equal(await w.look(), "updated"); assert.deepEqual(w.tried, ["bbb111", "ccc111"]); assert.deepEqual(w.told, []);
});

test("a version installed by hand and taken back is not installed again", async () => {
	const w = world({ live: "bbb", main: "bbb111" }); await w.look(); w.live = "aaa"; await w.look(); assert.deepEqual(w.tried, []);
});

test("a failing commit is tried twice and told once; the next commit is tried again", async () => {
	const w = world({ main: "bbb111", result: { code: 1, out: "building\n[update] nothing was switched: no answer" } });
	for (let i = 0; i < 5; i++) await w.look();
	assert.equal(w.tried.length, 2); assert.equal(w.told.length, 1); assert.match(w.told[0], /aaa stays: .*no answer/); assert.equal(w.live, "aaa");
	w.main = "ccc111"; w.result = { code: 0, out: "" }; assert.equal(await w.look(), "updated");
});

test("an update by hand that is running is no failed try", async () => {
	const w = world({ main: "bbb111", result: { code: 1, out: "nothing was switched: another update is running (pid 5)" } });
	for (let i = 0; i < 3; i++) assert.equal(await w.look(), "busy"); assert.deepEqual(w.told, []);
});

test("live, but the hub did not follow: the owner hears it", async () => {
	const w = world({ main: "bbb111", result: { code: 0, out: "[update] live\n[update] phi's hub NOT renewed: x" } }); await w.look(); assert.match(w.told[0], /is live, but: .*NOT renewed/);
});
