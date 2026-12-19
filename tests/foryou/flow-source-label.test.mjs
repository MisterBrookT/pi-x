// @area 4u @speed commit
// brook 12-10: "there dont show source, which is bad, at least, it should say where it comes from, like 1) wechat xx
// 2) feishu ... 3) ... 4) pr ... so that is clear". Every strip row carries one plain label (fromLabel), and the phone
// strip shows it before the text.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { fromLabel, forYouStrip, forYouDetail } = await import("../../plugins/foryou/for-you-list.ts");
const db = await import("../../plugins/foryou/db.ts");

// brook 2026-12-13: "A short source label first on every row wherever rows show ... `WeChat: 刘洋53`, `Feishu: mango-dev`,
// `PR #253`, `mlinfra watchdog`, `Health`, `Session: x` ... the long key shows only in the opened item." One case per kind.
const KINDS = [
	["WeChat", "WeChat: 刘洋53", "wechat:wxid_1", "WeChat: 刘洋53"],
	["Feishu", "mango-dev", "feishu:oc_9", "Feishu: mango-dev"],
	["DingTalk", "DingTalk: 工作通知", "dingtalk:6", "DingTalk: 工作通知"],
	["Gmail", "Gmail", "gmail:inbox", "Gmail"],
	["PR", "mlinfra", "intake:mlinfra:pr:253", "PR #253"],
	["PR/CI gate", "mlinfra", "intake:mlinfra:merge-gate:example/kestrel main", "PR/CI"],
	["watchdog", "mlinfra", "intake:mlinfra:tracked-runs:pool-ev", "mlinfra watchdog"],
	["Health", "health", "health:accounts", "Health"],
	["Session", "mlinfra", "", "Session: mlinfra"],
	["Session (none)", "", "", "Session: 4u"],
];
for (const [kind, source, key, want] of KINDS) test(`source label (${kind}): ${want}`, () => assert.equal(fromLabel(source, key), want));

test("the long watchdog key shows only in the opened item", () => {
	const dir = mkdtempSync(join(tmpdir(), "fy-label-"));
	const it = db.insertItem({ title: "pool-ev stalled", source: "mlinfra", sourceKey: "intake:mlinfra:tracked-runs:pool-ev", created: "2026-12-10T10:00:00Z" }, dir, { kind: "direct-prompt" });
	const row = forYouStrip(dir).rows[0];
	assert.equal(row.from, "mlinfra watchdog");
	assert.doesNotMatch(`${row.from} ${row.text}`, /tracked-runs/);
	assert.match(forYouDetail(it.id, dir).join("\n"), /tracked-runs:pool-ev/);
	db.closeDb(dir);
});

test("every strip row has its label, and the phone strip draws it before the text", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fy-label-"));
	db.insertItem({ title: "reply to the reimbursement", source: "WeChat: 某大 许晴 报销", sourceKey: "wechat:meijia", created: "2026-12-10T10:00:00Z" }, dir, { kind: "direct-prompt" });
	db.insertItem({ title: "disk 100%", source: "mlinfra", sourceKey: "intake:mlinfra:bmc-watch:server-g-disk", created: "2026-12-10T11:00:00Z" }, dir, { kind: "direct-prompt" });
	assert.deepEqual(forYouStrip(dir).rows.map(r => r.from), ["mlinfra watchdog", "WeChat: 某大 许晴 报销"]);
	// brook 12-19: the row text is one helper (fyRowText, 07a-timeline.ts) both pages draw with.
	assert.match((await import("../../plugins/foryou/web/js/06-live-strip.ts")).default, /fyRowText\(r\)/);
	const page = (await import("../../plugins/foryou/web/js/07a-timeline.ts")).default;
	assert.match(page, /r\.from\?'<small class="sr-from">'\+esc\(r\.from\)\+'<\/small>':''\)\+esc\(r\.text\)/);
	db.closeDb(dir);
});
