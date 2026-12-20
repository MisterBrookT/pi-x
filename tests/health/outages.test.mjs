// @area health @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
process.env.PHI_HOME = mkdtempSync("/tmp/phi-outages-");
const { scanOutages } = await import("../../plugins/health/outages.ts");

test("alerts once after ten minutes and clears after a good reply", async () => {
 const sent = [];
 const base = { id: "desk-1", name: "desk", role: "desk", replyFailed: true, lastReply: 1 };
 await scanOutages({ sessions: [base], now: 0, notify: async a => sent.push(a) });
 await scanOutages({ sessions: [base], now: 10 * 60_000, notify: async a => sent.push(a) });
 await scanOutages({ sessions: [base], now: 20 * 60_000, notify: async a => sent.push(a) });
 assert.equal(sent.length, 1);
 await scanOutages({ sessions: [{ ...base, replyFailed: false, lastReply: 21 * 60_000 }], now: 21 * 60_000, notify: async a => sent.push(a) });
 await scanOutages({ sessions: [{ ...base, replyFailed: true, lastReply: 21 * 60_000 }], now: 32 * 60_000, notify: async a => sent.push(a) });
 assert.equal(sent.length, 2);
});
