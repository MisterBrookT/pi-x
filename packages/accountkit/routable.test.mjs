// @area models @speed fast
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as k from "./index.ts";
const now = 2_000_000_000_000;
function fixture(t) {
	const old = process.env.PIX_HOME,
		route = process.env.PIX_CLAUDE_ROUTE;
	const root = mkdtempSync(join(tmpdir(), "account-routable-"));
	process.env.PIX_HOME = root;
	delete process.env.PIX_CLAUDE_ROUTE;
	t.after(() => {
		if (old === undefined) delete process.env.PIX_HOME;
		else process.env.PIX_HOME = old;
		if (route === undefined) delete process.env.PIX_CLAUDE_ROUTE;
		else process.env.PIX_CLAUDE_ROUTE = route;
		rmSync(root, { recursive: true, force: true });
	});
	const put = (f, v) => writeFileSync(join(root, f), JSON.stringify(v));
	const get = (f) => JSON.parse(readFileSync(join(root, f), "utf8"));
	put("accounts.json", {
		accounts: [
			{ id: "disabled", disabled: true },
			{ id: "unready", configDir: join(root, "missing") },
			{ id: "denied" },
			{ id: "good" },
			{ id: "cool" },
		],
	});
	put("accounts-health.json", {
		denied: { reason: "oauth_org_denied", status: 403, at: now - 1000 },
	});
	put("accounts-usage.json", {
		_active: { id: "denied" },
		disabled: { left: 99 },
		denied: { left: 99 },
		good: { left: 40 },
		cool: { left: 99, coolUntil: now + 60_000 },
	});
	return { put, get };
}
test("auto excludes disabled, unready and recent org denials, keeps quota cooling last", (t) => {
	fixture(t);
	assert.deepEqual(
		k.plan(now).map((a) => a.id),
		["good", "cool"],
	);
});
test("global pinned route fails closed for each unroutable account without changing route", (t) => {
	fixture(t);
	for (const id of ["disabled", "unready", "denied"]) {
		process.env.PIX_CLAUDE_ROUTE = id;
		assert.deepEqual(k.plan(now), []);
		assert.equal(k.choice(), id);
	}
	process.env.PIX_CLAUDE_ROUTE = "cool";
	assert.deepEqual(
		k.plan(now).map((a) => a.id),
		["cool"],
	);
});
test("denial expires exactly at six hours; other 403s and unauthorized are not permanent exclusions", (t) => {
	const f = fixture(t);
	for (const [reason, at, excluded] of [
		["oauth_org_denied", now - 6 * 3600_000 + 1, true],
		["oauth_org_denied", now - 6 * 3600_000, false],
		["other", now, false],
		["unauthorized", now, false],
	]) {
		f.put("accounts-health.json", { denied: { status: 403, reason, at } });
		assert.equal(
			k.plan(now).some((a) => a.id === "denied"),
			!excluded,
		);
	}
});
test("plan persists removal of all skipped global/session pointers, preserving unrelated session fields", (t) => {
	const f = fixture(t);
	f.put("session-accounts.json", {
		one: { pin: "denied", active: "disabled", at: 10, extra: "keep" },
		two: { pin: "unready", active: "missing" },
		three: { pin: "good", active: "good" },
	});
	assert.equal(k.plan(now, "one")[0].id, "good");
	const sessions = f.get("session-accounts.json");
	assert.equal(sessions.one.pin, undefined);
	assert.equal(sessions.one.active, undefined, "plan records nothing per session (brook 11-09)");
	assert.equal(sessions.one.extra, "keep");
	assert.equal(sessions.two.pin, undefined);
	assert.equal(sessions.two.active, undefined);
	assert.equal(sessions.three.pin, undefined, "legacy session pins are dropped (brook 11-09)");
	assert.equal(sessions.three.active, "good");
	assert.deepEqual(f.get("accounts-usage.json")._active, { id: "good" }, "the stale shared pointer is replaced by the shared pick");
});
test("read-only session summaries do not advertise unavailable accounts", (t) => {
	const f = fixture(t);
	f.put("session-accounts.json", { one: { pin: "denied", active: "unready" } });
	assert.equal(k.lastAccountUsed("one", "claude", now), undefined);
});
test("stale supplied orders cannot send unready or health-denied accounts", async (t) => {
	fixture(t);
	const calls = [];
	await k.attemptAccounts(
		[
			{ id: "unready", configDir: "/no-such-profile" },
			{ id: "denied" },
			{ id: "good" },
		],
		async (a) => {
			calls.push(a.id);
			return new Response("ok");
		},
		{ oauth: true },
	);
	assert.deepEqual(calls, ["good"]);
});
test("a session pin or shared pointer to a cooled account is cleared on read; it routes to an awake account (brook 11-04)", (t) => {
	const f = fixture(t);
	f.put("accounts-usage.json", { _active: { id: "cool" }, good: { left: 40 }, cool: { left: 0, coolUntil: now + 60_000 } });
	f.put("session-accounts.json", { s: { pin: "cool", active: "cool", at: 1 } });
	assert.equal(k.lastAccountUsed("s", "claude", now), "cool", "the record names the account actually used");
	assert.equal(k.plan(now, "s")[0].id, "good");
	const s = f.get("session-accounts.json").s;
	assert.equal(s.pin, undefined);
	assert.equal(s.active, undefined);
	assert.deepEqual(f.get("accounts-usage.json")._active, { id: "good" }, "the stale shared pointer is replaced by the shared pick");
	assert.deepEqual(k.plan(now).map(a => a.id), ["good", "cool"], "the cooled account stays as last-resort fallback");
});
test("a profile with only Claude Code's first-launch .claude.json is not ready; one with oauthAccount is", (t) => {
	fixture(t);
	const dir = mkdtempSync(join(tmpdir(), "profile-"));
	writeFileSync(join(dir, ".claude.json"), JSON.stringify({ firstStartTime: "x" }));
	assert.equal(k.ready({ id: "x", label: "x", configDir: dir }), false);
	writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@b" } }));
	assert.equal(k.ready({ id: "x", label: "x", configDir: dir }), true);
});
test("refreshUsage covers every logged-in account, records the second, skips fresh ones and survives one failure", async (t) => {
	const f = fixture(t);
	const mk = (login) => { const d = mkdtempSync(join(tmpdir(), "profile-")); if (login) writeFileSync(join(d, ".credentials.json"), "{}"); return d; };
	f.put("accounts.json", { accounts: [
		{ id: "a", label: "A", configDir: mk(true) }, { id: "b", label: "B", configDir: mk(true) },
		{ id: "broken", label: "X", configDir: mk(true) }, { id: "nologin", label: "N", configDir: mk(false) }, { id: "off", label: "O", disabled: true },
	] });
	f.put("accounts-usage.json", { b: { left: 0, coolUntil: Date.now() + 3600_000, checkedAt: 1 } });
	const asked = [];
	const fetch = async (_u, o) => {
		const who = o.headers.Authorization.slice(7); asked.push(who);
		if (who === "broken") return new Response("no", { status: 500 });
		return Response.json({ five_hour: { utilization: who === "a" ? 10 : 30, resets_at: "2030-01-01T05:00:00Z" }, seven_day: { utilization: 50, resets_at: "2030-01-07T00:00:00Z" } });
	};
	const r = await k.refreshUsage({ token: async (a) => a.id, fetch });
	assert.deepEqual(asked, ["a", "b", "broken"]);
	assert.deepEqual(r.map(x => [x.id, x.status]), [["a", "updated"], ["b", "updated"], ["broken", "failed"]]);
	const u = f.get("accounts-usage.json");
	assert.equal(u.b.left, 50);
	assert.equal(u.b.coolUntil, undefined, "a real reading with room left ends the stale cooldown");
	assert.equal(u.b.sevenDayResetsAt, "2030-01-07T00:00:00Z");
	assert.equal(u.a.fiveHourResetsAt, "2030-01-01T05:00:00Z");
	asked.length = 0;
	const again = await k.refreshUsage({ token: async (a) => a.id, fetch });
	assert.deepEqual(asked, ["broken"], "checked within 4 min: skipped");
	assert.deepEqual(again.filter(x => x.status === "fresh").map(x => x.id), ["a", "b"]);
});
