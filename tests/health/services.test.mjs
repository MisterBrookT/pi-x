// @area health @speed commit
// tools 2026-12-26: a stopped 4u daemon or msgsync told nobody: 4u's own problem line is written by the daemon itself. Rule: one
// alert each, with a text that does not change while it lasts, and none for time the Mac slept.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { checkDaemon, checkMsgsync } = await import("../../plugins/health/services.ts");
const MIN = 60_000, HOUR = 60 * MIN, T = Date.parse("2026-12-26T00:00:00Z"), tick = new Date(T).toISOString();

test("4u daemon: no finished round for an hour of awake time fails, with one text", () => {
	const at = (now, o = {}) => checkDaemon({ tick, everyMs: 10 * MIN, wokeAt: 0, ...o }, T + now);
	assert.deepEqual(at(59 * MIN), {});
	assert.match(at(61 * MIN).fail, /4u daemon/); assert.deepEqual(at(9 * HOUR), at(61 * MIN));
	assert.deepEqual(at(9 * HOUR, { wokeAt: T + 9 * HOUR - 10 * MIN }), { skip: true }, "just woke: not known yet");
	assert.deepEqual(at(2 * HOUR, { everyMs: HOUR }), {}, "a longer interval gets three rounds");
	for (const bad of [undefined, "", "soon"]) assert.deepEqual(at(9 * HOUR, { tick: bad }), { skip: true });
});

const fake = body => { const home = mkdtempSync(join(tmpdir(), "msgsync-")); mkdirSync(join(home, "workspace/msgsync"), { recursive: true }); if (body) writeFileSync(join(home, "workspace/msgsync/msgsync.py"), body); return home; };
const run = (home, o = {}) => checkMsgsync({ home, wokeAt: 0, ...o }, T);
test("msgsync: its own check decides; the text names what failed, never an age", async () => {
	assert.deepEqual(await run(fake("print('wechat  OK   last good sync 9 min ago')")), {});
	const late = n => fake(`import sys\nprint('backup  OK   newest 7 h ago')\nprint('wechat  FAIL last good sync ${n} min ago')\nprint('feishu  FAIL last good sync never')\nsys.exit(1)`);
	const r = await run(late(95));
	assert.match(r.fail, /wechat, feishu/); const said = x => x.fail.replace(/\S*workspace/, ""); // the random folder name can hold any digits
	assert.doesNotMatch(said(r), /backup|95/); assert.equal(said(await run(late(140))), said(r));
	assert.deepEqual(await run(late(600), { wokeAt: T - 40 * MIN }), { skip: true }, "after a night asleep, two syncs get their chance first");
	assert.match((await run(late(600), { wokeAt: T - 46 * MIN })).fail, /wechat, feishu/);
});
test("msgsync: a check that crashes or hangs is a failure; not installed is none; its data without the script is", async () => {
	assert.match((await run(fake("raise SystemError('x')"))).fail, /did not run/);
	assert.match((await run(fake("import time; time.sleep(20)"), { limitMs: 300 })).fail, /did not run/);
	const none = fake(); assert.deepEqual(await run(none), { skip: true });
	mkdirSync(join(none, "data/msg"), { recursive: true }); writeFileSync(join(none, "data/msg/msg.db"), "");
	assert.match((await run(none)).fail, /missing/);
});

test("a config.json that does not load is told once, by the config check, not by the 4u daemon's too", async () => {
	const { CHECKS, runChecks } = await import("../../plugins/health/runner.ts"), { phiHome } = await import("../../plugins/shared/phi-home.ts");
	mkdirSync(phiHome(), { recursive: true }); writeFileSync(join(phiHome(), "config.json"), "{ broken");
	const r = await runChecks(CHECKS.filter(c => ["config", "4u-daemon"].includes(c.id)));
	assert.deepEqual(r.filter(x => x.fail).map(x => x.id), ["config"]);
});
