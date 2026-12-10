// @area health @speed commit
// Migration step 2: parity between each old store and its view of the log. Mismatches are real differences; subjects
// the log does not know yet are "untracked", never mismatches. Results become watchdog events (the 7-day gate).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fySeed } from "../helpers/fy-db.mjs";
const T = mkdtempSync(join(tmpdir(), "parity-")), R = join(T, "events");
process.env.STATE_EVENTS = R;
const S = await import("../../state/index.ts");
const P = await import("../../state/parity.ts");
const at = (ts, kind, subj, event, fields) => S.emit(kind, subj, event, { ts, root: R, fields });


test("runParity writes one watchdog event per store; cleanDays counts clean days back from now", () => {
	const phi = join(T, "phi"), pro = join(phi, "proactive"); mkdirSync(pro, { recursive: true });
	fySeed(pro, JSON.stringify({ id: "a", title: "A", status: "pending", line: "x" }));
	const res = P.runParity({ phi, proactive: pro, root: R });
	assert.equal(res.length, 4, "brook 11-20: no inbox.jsonl parity (4u loops live in foryou.db)");
	const W = join(T, "w"), day = 86400, now = 10 * day;
	for (const d of [1, 2, 3]) S.emit("watchdog", "parity-x", "cleared", { ts: now - d * day - 10, root: W });
	assert.equal(P.cleanDays("x", W, now), 0, "nothing today");
	S.emit("watchdog", "parity-x", "cleared", { ts: now - 10, root: W }); assert.equal(P.cleanDays("x", W, now), 4);
	S.emit("watchdog", "parity-x", "alert", { ts: now - 5, root: W }); assert.equal(P.cleanDays("x", W, now), 0, "an alert today resets the count");
});