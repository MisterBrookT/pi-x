// @area 4u @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { newSince } from "../../plugins/foryou/proactive.ts";
import { adapterFor, adapters, parseFeishu, parseFeishuThreads, withThreads } from "../../plugins/foryou/proactive-sources.ts";

const raw = { data: { messages: [
	{ message_id: "m3", create_time: "18:42", sender: { name: "Noel  " }, content: "doc ready ![Image](img_x)" },
	{ message_id: "m2", create_time: "18:41", sender: { name: "brook" }, content: "got it", deleted: true },
	{ message_id: "m1", create_time: "18:40", sender: { name: "brook" }, content: "hi" },
] } };

test("parseFeishu: oldest first, drops deleted, trims names, hides images", () => {
	const m = parseFeishu(raw);
	assert.deepEqual(m.map(x => x.id), ["m1", "m3"]);
	assert.equal(m[1].sender, "Noel");
	assert.equal(m[1].text, "doc ready [image]");
});

test("newSince: only after cursor; unknown cursor returns all", () => {
	const m = parseFeishu(raw);
	assert.deepEqual(newSince(m, "m1").map(x => x.id), ["m3"]);
	assert.deepEqual(newSince(m, "m3"), []);
	assert.equal(newSince(m, "gone").length, 2);
});

test("sources are pluggable: unknown kind errors, command adapter reads JSON", async () => {
	assert.throws(() => adapterFor({ kind: "pigeon", id: "x", name: "x" }), /unknown source kind "pigeon"/);
	assert.ok(adapters.feishu && adapters.command);
	const cmd = `echo '[{"id":"e1","time":"t","sender":" Ann ","text":"hi"}]'`;
	const msgs = await adapterFor({ kind: "command", id: "mail", name: "Mail", command: cmd }).fetch({ kind: "command", id: "mail", name: "Mail", command: cmd });
	assert.deepEqual(msgs, [{ id: "e1", time: "t", sender: "Ann", text: "hi" }]);
});

test("feishu-all expands to every chat; explicit entries keep their project; no duplicates", async () => {
  const { parseFeishuChats, expandSources, adapters } = await import("../../plugins/foryou/proactive-sources.ts");
  assert.deepEqual(parseFeishuChats({ data: { chats: [{ chat_id: "oc_1", name: "A " }, { name: "no id" }] } }), [{ kind: "feishu", id: "oc_1", name: "A" }]);
  const real = adapters["feishu-all"].expand;
  adapters["feishu-all"].expand = async () => [{ kind: "feishu", id: "oc_1", name: "A" }, { kind: "feishu", id: "oc_2", name: "B" }];
  try {
    const out = await expandSources([{ kind: "feishu", id: "oc_2", name: "B", project: "~/p" }, { kind: "feishu-all", id: "all", name: "All" }]);
    assert.deepEqual(out.map(s => s.id), ["oc_2", "oc_1"]);
    assert.equal(out[0].project, "~/p");
  } finally { adapters["feishu-all"].expand = real; }
});

test("Feishu thread replies (missing from chat history) are merged into their chat by time", () => {
	const by = parseFeishuThreads({ data: { messages: [
		{ chat_id: "c1", thread_id: "t", message_id: "r1", create_time: "2026-10-14 11:53", sender: { name: "胡军62" }, content: "@王梓萱 先下掉？" },
		{ chat_id: "c1", message_id: "top", create_time: "2026-10-14 11:00", sender: { name: "x" }, content: "top-level: already in history" },
		{ chat_id: "c2", thread_id: "t2", message_id: "r2", create_time: "2026-10-14 09:00", sender: { name: "y" }, content: "hi", deleted: true },
	] } });
	assert.deepEqual([...by.keys()], ["c1"], "only live thread replies");
	const chat = [{ id: "a", time: "2026-10-14 11:50", sender: "x", text: "1" }, { id: "b", time: "2026-10-14 12:00", sender: "x", text: "2" }];
	const all = withThreads(chat, [...by.get("c1"), { id: "a", time: "2026-10-14 11:50", sender: "x", text: "dup" }]);
	assert.deepEqual(all.map(m => m.id), ["a", "r1", "b"]);
	assert.match(all[1].text, /^\(in a thread\) @王梓萱/);
});

test("newSince: when the cursor message is gone (old thread reply), only messages after its time count", async () => {
	const { newSince } = await import("../../plugins/foryou/proactive.ts");
	const msgs = [{ id: "a", time: "2026-10-14 10:00" }, { id: "b", time: "2026-10-14 12:00" }];
	assert.deepEqual(newSince(msgs, "gone", "2026-10-14 11:00").map(m => m.id), ["b"]);
	assert.deepEqual(newSince(msgs, "a", "x").map(m => m.id), ["b"]);
});

test("regression: one failing expansion (DingTalk) keeps the other expansions and explicit projects", async () => {
  const { expandSources } = await import("../../plugins/foryou/proactive-sources.ts");
  const orig = { f: adapters["feishu-all"].expand, d: adapters["dingtalk-all"].expand };
  adapters["feishu-all"].expand = async () => [{ kind: "feishu", id: "oc_1", name: "A" }, { kind: "feishu", id: "oc_2", name: "B" }];
  adapters["dingtalk-all"].expand = async () => { throw new Error("DingTalk local read timed out after 60000ms; grant phi App Data / Full Disk Access permission for DingTalk"); };
  try {
    const errors = [], ok = [];
    const out = await expandSources([{ kind: "dingtalk-all", id: "all", name: "DingTalk" }, { kind: "feishu", id: "oc_2", name: "B", project: "~/p" }, { kind: "feishu-all", id: "all", name: "Feishu" }], { guard: async () => undefined, onError: (s, e) => errors.push([s.name, e.message]), onSuccess: s => ok.push(s.name) });
    assert.deepEqual(out.map(s => [s.id, s.project]), [["oc_2", "~/p"], ["oc_1", undefined]]);
    assert.deepEqual(errors.map(e => e[0]), ["DingTalk"]);
    assert.deepEqual(ok, ["Feishu"]);
    await assert.rejects(expandSources([{ kind: "dingtalk-all", id: "all", name: "DingTalk" }], { guard: async () => undefined }), /timed out/, "without hooks errors still throw");
  } finally { adapters["feishu-all"].expand = orig.f; adapters["dingtalk-all"].expand = orig.d; }
});

test("health: DingTalk permission shows at once with its own label and clears on success; network still waits 3 ticks", async () => {
  const { trackHealth, healthSummary, problemText } = await import("../../plugins/foryou/proactive.ts");
  const err = "DingTalk local read timed out after 60000ms; grant phi App Data / Full Disk Access permission for DingTalk";
  assert.equal(problemText(err), "Mac permission required");
  assert.notEqual(problemText("Gmail API permission denied"), "Mac permission required", "remote service permissions are not Mac privacy settings");
  assert.equal(problemText("fetch timed out"), "network");
  let s = trackHealth({}, [{ source: "DingTalk", error: err }, { source: "WeChat: X", error: "ETIMEDOUT" }], ["Feishu"], "t1");
  assert.deepEqual(healthSummary(s), [{ text: "DingTalk: Mac permission required (DingTalk)", since: "t1" }]);
  s = trackHealth(s, [], ["DingTalk", "WeChat: X"], "t2");
  assert.deepEqual(healthSummary(s), []);
  assert.deepEqual(s, {});
});

test("firstSeen: a chat first seen mid-run judges messages since the last check, not none (Parker 10-28)", async () => {
  const { firstSeen } = await import("../../plugins/foryou/proactive.ts");
  const msgs = [
    { id: "910", time: "2026-09-25 12:56", sender: "Parker", text: "old" },
    { id: "921", time: "2026-10-28 11:44", sender: "Parker", text: "new 1" },
    { id: "923", time: "2026-10-28 11:44", sender: "Parker", text: "new 2" },
  ];
  // A fixed clock, the morning it happened: the 1-day window would otherwise make this fail once 10-29 passed.
  // Daemon already ran before (it knows when it last checked): new messages since then are judged.
  assert.deepEqual(firstSeen(msgs, "2026-10-28T03:38:06.322Z", 8, Date.parse("2026-10-28T04:00:00Z")).cursor, { id: "910", time: "2026-09-25 12:56" });
  // Very first daemon run (no last check): keep "don't flood", everything counts as seen.
  assert.deepEqual(firstSeen(msgs, undefined, 8).cursor, { id: "923", time: "2026-10-28 11:44" });
  // Nothing new since the last check: cursor at the end, nothing judged.
  assert.deepEqual(firstSeen(msgs.slice(0, 1), "2026-10-28T03:38:06.322Z", 8).cursor, { id: "910", time: "2026-09-25 12:56" });
  // Only a recent window counts, so a long-stopped daemon does not flood: older than the window is seen.
  assert.equal(firstSeen(msgs, "2026-10-01T00:00:00Z", 8, Date.parse("2026-10-28T04:00:00Z")).cursor.id, "910");
  assert.equal(firstSeen(msgs, "2026-10-01T00:00:00Z", 8, Date.parse("2026-10-29T04:00:00Z")).cursor.id, "923");
});

// Rule: a second Feishu account is one more feishu-all source with its own lark-cli profile; its chats, reads and threads use that profile.
test("feishu-all with a profile: its chats carry the profile and every lark-cli call passes --profile", async () => {
	const { parseFeishuChats, larkArgs } = await import("../../plugins/foryou/proactive-sources.ts");
	const src = { kind: "feishu-all", id: "all", name: "Feishu lab", profile: "lab" };
	assert.deepEqual(parseFeishuChats({ data: { chats: [{ chat_id: "oc_9", name: "审稿群" }] } }, src), [{ kind: "feishu", id: "oc_9", name: "审稿群", profile: "lab" }]);
	assert.deepEqual(parseFeishuChats({ data: { chats: [{ chat_id: "oc_1", name: "A" }] } }, { kind: "feishu-all", id: "all", name: "Feishu" }), [{ kind: "feishu", id: "oc_1", name: "A" }]);
	assert.deepEqual(larkArgs({ kind: "feishu", id: "c", name: "n", profile: "lab" }, ["im", "x"]), ["--profile", "lab", "im", "x"]);
	assert.deepEqual(larkArgs({ kind: "feishu", id: "c", name: "n" }, ["im", "x"]), ["im", "x"]);
	assert.match(adapters.feishu.howToRead({ kind: "feishu", id: "c", name: "n", profile: "lab" }, ["m1"]), /--profile lab/);
});
