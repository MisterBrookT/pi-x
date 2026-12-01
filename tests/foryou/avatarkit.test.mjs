// @area 4u @group commit
// @passes-on-base removed the tests of the deleted dead file plugins/foryou/who.ts (knip cleanup)
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const kit = await jiti.import("../../plugins/foryou/avatarkit.ts");
const { parseVerdict, publicItem } = await jiti.import("../../plugins/foryou/proactive.ts");

test("the judge's 'who' reaches the loop and the phone feed", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [{ title: "Reply to Oak", why: "asked", action: "reply", who: "Oak", for: "me", evidence: "@brook" }] }));
	assert.deepEqual(v.alerts[0].who, { name: "Oak" });
	assert.deepEqual(publicItem({ id: "1", title: "t", why: "w", action: "a", refs: [], source: "s", sourceKey: "", howToRead: "", status: "pending", at: "", who: { name: "Oak", source: "feishu" } }).who, { name: "Oak", source: "feishu" });
});

test("avatarkit caches a found photo and remembers a miss (initials) without refetching", () => {
	process.env.PIX_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
	let calls = 0;
	const f = kit.avatarFile({ name: "A", source: "wechat" }, { lookup: () => (calls++, "https://x/a"), fetchUrl: () => Buffer.alloc(500, 1) });
	assert.ok(f && existsSync(f));
	assert.equal(kit.avatarFile({ name: "A", source: "wechat" }, { lookup: () => (calls++, "u") }), f);
	assert.equal(kit.avatarFile({ name: "B", source: "feishu" }, { lookup: () => (calls++, undefined) }), undefined);
	assert.equal(kit.avatarFile({ name: "B", source: "feishu" }, { lookup: () => (calls++, undefined) }), undefined);
	assert.equal(calls, 2);
	delete process.env.PIX_HOME_OVERRIDE;
});

test("a card's comment is its last note (no session status lines; brook 11-18)", async () => {
	const { latestWord } = await jiti.import("../../plugins/foryou/proactive-store.ts");
	assert.equal(latestWord({ id: "y", session: "s1", note: "- 2026-10-22: 10-22: done X" }).text, "done X");
});


test("aliases map an ambiguous or photo-less name to a real account", async () => {
	const { writeFileSync, mkdirSync } = await import("node:fs");
	process.env.PIX_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
	mkdirSync(kit.avatarDir(), { recursive: true });
	writeFileSync(join(kit.avatarDir(), "aliases.json"), JSON.stringify({ "谢琳": { source: "wechat", id: "wxid_c" } }));
	assert.deepEqual(kit.resolveWho({ name: "谢琳", source: "gmail" }), { name: "谢琳", source: "wechat", id: "wxid_c" });
	assert.deepEqual(kit.resolveWho({ name: "Oak", source: "feishu" }), { name: "Oak", source: "feishu" });
	delete process.env.PIX_HOME_OVERRIDE;
});

test("phone: post photos come through the relay as JSON; the route is allow-listed and bounded", async () => {
  const { avatarRoute, forYouRelayAllowed } = await jiti.import("../../plugins/foryou/hub.ts");
  const key = q => "/api/foryou/avatar/" + Buffer.from(q).toString("base64url");
  assert.ok(forYouRelayAllowed(key("name=Oak&source=feishu"), "GET"));
  assert.ok(!forYouRelayAllowed("/api/foryou/avatar/../../x", "GET"));
  assert.ok(!forYouRelayAllowed(key("name=x"), "POST"));
  process.env.PIX_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
  try { assert.equal(avatarRoute(key("badge=nope")).status, 404); } finally { delete process.env.PIX_HOME_OVERRIDE; }
});
