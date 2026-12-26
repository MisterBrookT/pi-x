// @area 4u @speed commit
// @passes-on-base guards 37ef454 (11-03), which had no test: each reload of the hub left a timer that read the whole list every minute.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forYouHub } from "../../plugins/foryou/hub.ts";

test("starting the 4u hub again in one process leaves one minute timer; closing it leaves none", t => {
	const live = new Set(), set = globalThis.setInterval, clear = globalThis.clearInterval;
	t.after(() => { globalThis.setInterval = set; globalThis.clearInterval = clear; for (const h of live) clear(h); });
	globalThis.setInterval = (f, ms, ...a) => { const h = set(f, ms, ...a); if (ms === 60_000) live.add(h); return h; };
	globalThis.clearInterval = h => { live.delete(h); clear(h); };
	const dir = mkdtempSync(join(tmpdir(), "4u-timer-")), hub = { liveSessions: () => [], publish() {}, notify() {} }, start = () => forYouHub({ dir })(hub);
	start(); start(); const last = start(); t.after(() => last.close());
	assert.equal(live.size, 1);
	last.close(); assert.equal(live.size, 0);
});
