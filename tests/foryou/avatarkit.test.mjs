// @area 4u @speed commit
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
	process.env.PHI_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
	let calls = 0;
	const f = kit.avatarFile({ name: "A", source: "wechat" }, { lookup: () => (calls++, "https://x/a"), fetchUrl: () => Buffer.alloc(500, 1) });
	assert.ok(f && existsSync(f));
	assert.equal(kit.avatarFile({ name: "A", source: "wechat" }, { lookup: () => (calls++, "u") }), f);
	assert.equal(kit.avatarFile({ name: "B", source: "feishu" }, { lookup: () => (calls++, undefined) }), undefined);
	assert.equal(kit.avatarFile({ name: "B", source: "feishu" }, { lookup: () => (calls++, undefined) }), undefined);
	assert.equal(calls, 2);
	delete process.env.PHI_HOME_OVERRIDE;
});

test("a card's comment is its last note (no session status lines; brook 11-18)", async () => {
	const { latestWord } = await jiti.import("../../plugins/foryou/proactive-store.ts");
	assert.equal(latestWord({ id: "y", session: "s1", note: "- 2026-10-22: 10-22: done X" }).text, "done X");
});


test("aliases map an ambiguous or photo-less name to a real account", async () => {
	const { writeFileSync, mkdirSync } = await import("node:fs");
	process.env.PHI_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
	// brook 2026-12-15 (code audit item 14): resolveWho is internal now; an alias shows as the same cached photo as the account.
	const dir = join(process.env.PHI_HOME_OVERRIDE, ".phi", "avatars"); mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "aliases.json"), JSON.stringify({ "谢琳": { source: "wechat", id: "wxid_c" } }));
	const o = { lookup: () => "u", fetchUrl: () => Buffer.alloc(300) };
	assert.equal(kit.avatarFile({ name: "谢琳", source: "gmail" }, o), kit.avatarFile({ name: "x", source: "wechat", id: "wxid_c" }, o));
	assert.notEqual(kit.avatarFile({ name: "Oak", source: "feishu" }, o), kit.avatarFile({ name: "Oak", source: "gmail" }, o));
	delete process.env.PHI_HOME_OVERRIDE;
});

test("phone: post photos come through the relay as JSON; the route is allow-listed and bounded", async () => {
  const { avatarRoute, forYouRelayAllowed } = await jiti.import("../../plugins/foryou/hub.ts");
  const key = q => "/api/foryou/avatar/" + Buffer.from(q).toString("base64url");
  assert.ok(forYouRelayAllowed(key("name=Oak&source=feishu"), "GET"));
  assert.ok(!forYouRelayAllowed("/api/foryou/avatar/../../x", "GET"));
  assert.ok(!forYouRelayAllowed(key("name=x"), "POST"));
  process.env.PHI_HOME_OVERRIDE = mkdtempSync(join(tmpdir(), "ak-"));
  try { assert.equal(avatarRoute(key("badge=nope")).status, 404); } finally { delete process.env.PHI_HOME_OVERRIDE; }
});

// brook 2026-12-01 (nightly coverage under the floor): the real WeChat lookup reads wx-cli's contact cache — exact wxid,
// else remark/nickname; never a group chat. Feishu needs lark-cli; here it is absent, so it falls back to WeChat by exact name.
test("WeChat photo: wxid or exact name from wx-cli's contact cache, never a chatroom; unknown -> initials", { skip: !(await import("node:child_process")).spawnSync("sqlite3", ["-version"]).stdout?.length && "no sqlite3" }, async () => {
	const { execFileSync } = await import("node:child_process"), { mkdirSync } = await import("node:fs");
	const home = mkdtempSync(join(tmpdir(), "fy-av-wx-")), cache = join(home, ".wx-cli", "cache"); mkdirSync(cache, { recursive: true });
	execFileSync("sqlite3", [join(cache, "c.db"), `create table contact(username, remark, nick_name, big_head_url, small_head_url);
		insert into contact values('wxid_amy','Amy','amy99','https://img/amy-big','https://img/amy');
		insert into contact values('g1@chatroom','Team','Team','','https://img/team');
		insert into contact values('wxid_bob','','Bob','','https://img/bob');`]);
	const saved = process.env.PHI_HOME_OVERRIDE, savedPath = process.env.PATH; process.env.PHI_HOME_OVERRIDE = home;
	process.env.PATH = savedPath.split(":").filter(p => !existsSync(join(p, "lark-cli"))).join(":");
	try {
		const urls = [], fetchUrl = u => { urls.push(u); return Buffer.alloc(300, 1); };
		assert.ok(kit.avatarFile({ name: "x", source: "wechat", id: "wxid_amy" }, { fetchUrl }));
		assert.ok(kit.avatarFile({ name: "Bob", source: "wechat" }, { fetchUrl }));
		assert.ok(kit.avatarFile({ name: "Amy", source: "gmail" }, { fetchUrl }), "another app: exact name only");
		assert.equal(kit.avatarFile({ name: "Team", source: "wechat" }, { fetchUrl }), undefined, "a group chat is not a person");
		assert.equal(kit.avatarFile({ name: "Nobody", source: "feishu" }, { fetchUrl }), undefined);
		assert.deepEqual(urls, ["https://img/amy-big", "https://img/bob", "https://img/amy-big"]);
		assert.equal(kit.sourceIconFile("nope"), undefined);
	} finally { saved === undefined ? delete process.env.PHI_HOME_OVERRIDE : (process.env.PHI_HOME_OVERRIDE = saved); process.env.PATH = savedPath; }
});
