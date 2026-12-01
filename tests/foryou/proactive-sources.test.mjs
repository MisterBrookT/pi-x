// @area 4u @group commit
import test from "node:test";
import assert from "node:assert/strict";
import { adapters, parseGmail, parseWechat, parseWechatChats } from "../../plugins/foryou/proactive-sources.ts";
import { planBatch } from "../../plugins/foryou/proactive.ts";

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

test("regression: a new form email from someone else gets judged", () => {
	const msgs = parseGmail([{ id: "1", internalDate: "1", payload: { headers: [] } }, { id: "2", internalDate: "2", snippet: "fill the form", payload: { headers: [{ name: "From", value: "HR <hr@x>" }] } }]);
	const r = planBatch(msgs, "1", "小 brook", 0);
	assert.equal(r.judge, true);
	assert.deepEqual(r.fresh.map(x => x.id), ["2"]);
});

test("parseWechat: ids from local_id; empty sender in private chat becomes chat name", () => {
	const m = parseWechat({ data: { chat: "林涛", messages: [{ local_id: 1, sender: "", content: "中期考核", time: "t" }, { local_id: 2, sender: "小 brook", content: "ok" }] } });
	assert.deepEqual(m.map(x => [x.id, x.sender]), [["1", "林涛"], ["2", "小 brook"]]);
});

test("parseWechatChats: only recent groups/private chats, no official accounts or folders, honors exclude", () => {
	const s = (chat, username, chat_type, timestamp = 100) => ({ chat, username, chat_type, timestamp });
	const out = parseWechatChats({ data: { sessions: [
		s("G", "1@chatroom", "group"), s("微信支付", "gh_1", "official_account"), s("@placeholder_foldgroup", "@placeholder_foldgroup", "folded"),
		s("brandservicesessionholder", "brandservicesessionholder", "private"), s("Old", "2@chatroom", "group", 1), s("Noisy", "3@chatroom", "group"), s("林涛", "wxid_1", "private"), s("Service Notifications", "notifymessage", "private"),
	] } }, { sinceSec: 50, exclude: ["Noisy"] });
	assert.deepEqual(out, [{ kind: "wechat", id: "1@chatroom", name: "WeChat: G", chat: "group" }, { kind: "wechat", id: "wxid_1", name: "WeChat: 林涛", chat: "private" }]);
});

test("WeChat voice: the connector's inline transcript reaches the 4u filter as the message text", async () => {
  const { parseWechat } = await import("../../plugins/foryou/proactive-sources.ts");
  const msgs = parseWechat({ data: { chat: "某大 许晴 报销", messages: [{ local_id: 280, type: "语音", time: "2026-10-24 18:36", sender: "某大 许晴 报销", content: "[语音 11s] 英豪，刚刚谢琳说…稍等。" }] } });
  assert.equal(msgs[0].text, "[语音 11s] 英豪，刚刚谢琳说…稍等。");
});

test("wechatNamesGuard: named chats turning into raw ids get one daemon restart, with cooldown; id-only lists pass", async () => {
	const { wechatNamesGuard } = await import("../../plugins/foryou/proactive-sources.ts");
	const list = named => ({ data: { sessions: [
		{ username: "1@chatroom", chat: named ? "Group A" : "1@chatroom", chat_type: "group", timestamp: 1 },
		{ username: "wxid_b", chat: named ? "Bob" : "wxid_b", chat_type: "private", timestamp: 1 },
		{ username: "gh_x", chat: "gh_x", chat_type: "official_account", timestamp: 1 },
	] } });
	// A list that was never named (or legitimately id-only) passes untouched, no restart.
	let stops = 0; const stop = async () => { stops++; };
	const fresh = wechatNamesGuard();
	assert.deepEqual(await fresh(async () => list(false), stop), list(false));
	assert.equal(stops, 0);
	// Named, then all ids: one restart; recovered names pass.
	let t = 0; const g = wechatNamesGuard({ cooldownMs: 1000, now: () => t });
	await g(async () => list(true), stop);
	const reads = [list(false), list(true)];
	assert.deepEqual(await g(async () => reads.shift(), stop), list(true));
	assert.equal(stops, 1);
	// Restart does not help: throw (the check reads no WeChat chat, so no cursor moves and nothing is judged).
	t = 5000;
	await assert.rejects(g(async () => list(false), stop), /names missing.*after one daemon restart/);
	assert.equal(stops, 2);
	// Within cooldown: no restart loop, still refuses.
	t = 5500;
	await assert.rejects(g(async () => list(false), stop), /cooldown/);
	assert.equal(stops, 2);
});
