// @area health @speed commit
// Migration step 4: usage.ts reads session.turn events from the log, and the jsonl fills the gaps. USAGE_SOURCE=file is the rollback, =log the post-parity switch.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "ulog-")), R = join(T, "ev"), F = join(T, "turns.jsonl");
process.env.STATE_EVENTS = R;
const U = await import("../../plugins/account/usage.ts");
const S = await import("../../state/index.ts");
const t = (at, session, turn, total, part = "work") => ({ at: new Date(at).toISOString(), session, trigger: "user", provider: "p", model: "m", turn, total, part });

test("log first, file fills the gaps, no double counting; hop survives the round trip", () => {
	const a = t(1000, "phi", 0, 10, "hop"), b = t(2000, "phi", 1, 20), c = t(3000, "dash", 0, 30);
	writeFileSync(F, [a, b, c].map(x => JSON.stringify(x)).join("\n") + "\n");
	const { part, ...f } = b; S.emit("session", "id1", "turn", { root: R, ts: 2, fields: { ...f, hop: false } });
	const d = t(4000, "phi", 2, 40); { const { part, ...g } = d; S.emit("session", "id1", "turn", { root: R, ts: 4, fields: { ...g, hop: false } }); }
	const rs = U.read(F, 0, R);
	assert.deepEqual(rs.map(r => [r.session, r.turn, r.total, r.part]), [["phi", 0, 10, "hop"], ["phi", 1, 20, "work"], ["dash", 0, 30, "work"], ["phi", 2, 40, "work"]]);
	process.env.USAGE_SOURCE = "file"; assert.equal(U.read(F, 0, R).length, 3);
	process.env.USAGE_SOURCE = "log"; assert.equal(U.read(F, 0, R).length, 2);
	delete process.env.USAGE_SOURCE;
	assert.equal(U.read(F, 2500, R).length, 2, "since filters both");
});

test("under a test without STATE_EVENTS, read() never touches the real log", async () => {
	const keep = process.env.STATE_EVENTS; delete process.env.STATE_EVENTS;
	try { assert.equal(U.read(F, 0).length, 3, "file only"); } finally { process.env.STATE_EVENTS = keep; }
});
