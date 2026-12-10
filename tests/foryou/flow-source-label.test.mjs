// @area 4u @speed commit
// brook 12-10: "there dont show source, which is bad, at least, it should say where it comes from, like 1) wechat xx
// 2) feishu ... 3) ... 4) pr ... so that is clear". Every strip row carries one plain label (fromLabel), and the phone
// strip shows it before the text.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { fromLabel, forYouStrip } = await import("../../plugins/foryou/for-you-list.ts");
const db = await import("../../plugins/foryou/db.ts");

test("the label names the app and chat, the watchdog check, a PR/CI check, health, or the session", () => {
	assert.equal(fromLabel("WeChat: 罗娟", "wechat:wxid_1"), "WeChat: 罗娟");
	assert.equal(fromLabel("mango-dev", "feishu:oc_9"), "Feishu: mango-dev");
	assert.equal(fromLabel("DingTalk: 工作通知", "dingtalk:6"), "DingTalk: 工作通知");
	assert.equal(fromLabel("Gmail", "gmail:inbox"), "Gmail");
	assert.equal(fromLabel("mlinfra", "intake:mlinfra:tracked-runs:pool-ev"), "Watchdog (mlinfra): tracked-runs:pool-ev");
	assert.equal(fromLabel("mlinfra", "intake:mlinfra:merge-gate:example/kestrel main"), "PR/CI (mlinfra): example/kestrel main");
	assert.equal(fromLabel("health", "health:accounts"), "Health: accounts");
	assert.equal(fromLabel("mlinfra", ""), "Session: mlinfra");
	assert.equal(fromLabel("", ""), "Session: 4u");
});

test("every strip row has its label, and the phone strip draws it before the text", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fy-label-"));
	db.insertItem({ title: "reply to the reimbursement", source: "WeChat: 某大 许晴 报销", sourceKey: "wechat:meijia", created: "2026-12-10T10:00:00Z" }, dir);
	db.insertItem({ title: "disk 100%", source: "mlinfra", sourceKey: "intake:mlinfra:bmc-watch:server-g-disk", created: "2026-12-10T11:00:00Z" }, dir);
	assert.deepEqual(forYouStrip(dir).rows.map(r => r.from), ["Watchdog (mlinfra): bmc-watch:server-g-disk", "WeChat: 某大 许晴 报销"]);
	const page = (await import("../../plugins/foryou/web/js/06-live-strip.ts")).default;
	assert.match(page, /r\.from\?'<small class="sr-from">'\+esc\(r\.from\)\+'<\/small>':''\)\+esc\(r\.text\)/);
	db.closeDb(dir);
});
