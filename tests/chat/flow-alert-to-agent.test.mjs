// @area chat @speed commit
// brook 12-10 (approved plan): "watchdog or health check goes directly to corresponding agents, deterministic, by rule
// match"; "if the owner session isn't running, the alert waits in its chat inbox and phi starts the session";
// brook sees a 4u item only when the agent needs him. Delivery is plugins/chat/alert.ts, CLI scripts/alert.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "alert-home-"));
const { deliverAlert, AlertError, START_COOLDOWN_MS, REMIND_MS } = await import("../../plugins/chat/alert.ts");

const room = (peers) => { const root = mkdtempSync(join(tmpdir(), "alert-chat-")); for (const p of peers) { mkdirSync(join(root, p.name, "inbox"), { recursive: true }); writeFileSync(join(root, p.name, "me.json"), JSON.stringify({ at: 1, ...p })); } return root; };
const inbox = (root, name) => readdirSync(join(root, name, "inbox")).sort().map(f => JSON.parse(readFileSync(join(root, name, "inbox", f), "utf8")));

test("an alert reaches its owner's inbox once per text; a live owner is not started", async () => {
	const root = room([{ name: "mlinfra", cwd: "/w/mlinfra", pid: process.pid, session: "s1" }]), starts = [];
	const launch = async (cwd, s) => { starts.push([cwd, s]); };
	const a = { to: "mlinfra", from: "mlinfra", key: "tracked-runs:pool-ev", text: "pool-ev: no events for 10 min" };
	assert.deepEqual(await deliverAlert(a, { root, launch }), { status: "sent", to: "mlinfra" });
	assert.deepEqual(await deliverAlert(a, { root, launch }), { status: "unchanged", to: "mlinfra" }, "same key and text: not sent again");
	assert.equal((await deliverAlert({ ...a, text: "pool-ev: no events for 30 min" }, { root, launch })).status, "sent", "new text: sent");
	const got = inbox(root, "mlinfra");
	assert.equal(got.length, 2); assert.equal(got[0].from, "mlinfra");
	assert.match(got[0].text, /^Alert \(tracked-runs:pool-ev\), yours to handle: pool-ev: no events for 10 min/);
	assert.match(got[0].text, /Fix it or check it\.$/);
	assert.deepEqual(starts, []);
});

// hub 12-14: an unchanged alert repeated every health run (11 times); now quiet until it changes, one reminder per REMIND_MS.
test("an unchanged alert is quiet until REMIND_MS, then reminded once", async () => {
	const root = room([{ name: "hub", cwd: "/w/hub", pid: process.pid, session: "s1" }]), launch = async () => {}, t = 1_800_000_000_000;
	const a = { to: "hub", from: "health", key: "memory-remind", text: "memory: pressure warn" };
	assert.equal((await deliverAlert(a, { root, launch, now: t })).status, "sent");
	assert.equal((await deliverAlert(a, { root, launch, now: t + REMIND_MS - 1 })).status, "unchanged");
	assert.equal((await deliverAlert(a, { root, launch, now: t + REMIND_MS })).status, "sent", "a reminder after REMIND_MS");
	assert.equal((await deliverAlert(a, { root, launch, now: t + REMIND_MS + 60_000 })).status, "unchanged", "quiet again after it");
	assert.ok(REMIND_MS >= 3_600_000);
});

// phi 12-17: the nightly alert came back every 4 h with the same text, about the same night, after it was fixed.
// An alert about a source run (`run`, the nightly's time) is sent once per run, never reminded; a new run may send it again.
test("an alert about a source run is sent once per run: no reminder after REMIND_MS; a new run with the same text is sent", async () => {
	const root = room([{ name: "phi", cwd: "/w/phi", pid: process.pid, session: "s3" }]), launch = async () => {}, t = 1_800_000_000_000;
	const a = { to: "phi", from: "health", key: "nightly-run", text: "nightly: 2 red since #56", run: "2026-12-16T20:12:14Z" };
	assert.equal((await deliverAlert(a, { root, launch, now: t })).status, "sent");
	assert.equal((await deliverAlert(a, { root, launch, now: t + REMIND_MS })).status, "unchanged", "same run: no 4 h reminder");
	assert.equal((await deliverAlert(a, { root, launch, now: t + 3 * REMIND_MS })).status, "unchanged");
	assert.equal((await deliverAlert({ ...a, run: "2026-12-17T20:12:00Z" }, { root, launch, now: t + 3 * REMIND_MS })).status, "sent", "a new run: sent again");
	assert.equal(inbox(root, "phi").length, 2);
});

test("an asleep owner gets it in its inbox and is started in its folder on its own session, once per cooldown", async () => {
	const root = room([{ name: "kestrel", cwd: "/w/kestrel", pid: 0, status: "gone", session: "s-k" }]), starts = [];
	const launch = async (cwd, s) => { starts.push([cwd, s]); };
	const t = 1_000_000;
	assert.deepEqual(await deliverAlert({ to: "kestrel", from: "mlinfra", key: "kestrel-nightly:12-10", text: "nightly red" }, { root, launch, now: t }), { status: "sent", to: "kestrel", started: true });
	await deliverAlert({ to: "kestrel", from: "mlinfra", key: "merge-gate:kestrel main", text: "CI red" }, { root, launch, now: t + 1000 });
	assert.deepEqual(starts, [["/w/kestrel", "s-k"]], "a burst starts it once");
	assert.equal(inbox(root, "kestrel").length, 2, "both wait in the inbox");
	await deliverAlert({ to: "kestrel", from: "mlinfra", key: "merge-gate:kestrel main", text: "CI red again" }, { root, launch, now: t + START_COOLDOWN_MS + 1 });
	assert.equal(starts.length, 2, "after the cooldown it is started again");
});

test("fixed: one note for a key that was sent, nothing for one that was not; an unknown owner is refused", async () => {
	const root = room([{ name: "hub", cwd: "/w/hub", pid: process.pid }]);
	assert.deepEqual(await deliverAlert({ to: "hub", from: "health", key: "memory", fixed: true }, { root }), { status: "not_open", to: "hub" });
	await deliverAlert({ to: "hub", from: "health", key: "memory", text: "swap 4 of 5 GB" }, { root });
	assert.deepEqual(await deliverAlert({ to: "hub", from: "health", key: "memory", fixed: true, text: "swap 1 GB" }, { root }), { status: "fixed", to: "hub" });
	assert.match(inbox(root, "hub").at(-1).text, /^Alert fixed \(memory\): swap 1 GB\.$/);
	await assert.rejects(deliverAlert({ to: "nobody", from: "x", key: "k", text: "t" }, { root }), AlertError);
	await assert.rejects(deliverAlert({ to: "hub", from: "x", key: "", text: "t" }, { root }), /key needed/);
});

// brook 2026-12-24: "our alert tricks every 10 mins? that's bad, maybe each day at most once?" The disk alert's text carries
// the free GB, so every health run looked like a new alert: 74 in one day.
test("a daily alert is sent at most once per 24 h, whatever its text, also after it cleared and came back", async () => {
	const root = room([{ name: "hub", cwd: "/w/hub", pid: process.pid, session: "s1" }]), launch = async () => {}, t = 1_800_000_000_000, H = 3_600_000;
	const a = { to: "hub", from: "health", key: "disk", daily: true };
	const at = async (h, o) => (await deliverAlert({ ...a, ...o }, { root, launch, now: t + h * H })).status;
	assert.equal(await at(0, { text: "disk: 8.6 GB free" }), "sent");
	for (let i = 1; i < 24; i++) assert.equal(await at(i, { text: `disk: ${i}.1 GB free` }), "unchanged");
	assert.equal(await at(23.5, { text: "", fixed: true }), "fixed");
	assert.equal(await at(23.8, { text: "disk: 9.9 GB free" }), "unchanged", "back within the day: quiet");
	assert.equal(await at(24, { text: "disk: 9.8 GB free" }), "sent");
	assert.equal(await at(25, { text: "disk: 9.7 GB free" }), "unchanged");
});
