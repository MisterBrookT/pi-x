// @area health @speed commit
// Migration step 1 (docs/archive/architecture-map.md): every store that is not yet in the event log gets a mirror event,
// written next to the old file. Append only; nothing reads it yet.
import "../account/phi-host.mjs";  // the account store as Phi binds it (phi.db, state log)
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "writers-"));
process.env.STATE_EVENTS = join(T, "events"); process.env.PHI_HOME = join(T, "phi"); process.env.PHI_PROACTIVE_DIR = join(T, "pro");
mkdirSync(process.env.PHI_HOME, { recursive: true }); mkdirSync(process.env.PHI_PROACTIVE_DIR, { recursive: true });
const S = await import("../../state/index.ts");
const ev = (kind, subj, event) => S.read(kind, subj).filter(e => e.event === event);

test("session.account and account.outcome", async () => {
	const A = await import("../../plugins/account/accounts.ts");
	A.recordAccountUsed("s3", "apple");
	assert.deepEqual(ev("session", "s3", "account").map(e => [e.provider, e.active]), [["claude", "apple"]]);
	A.noteOutcome("own", 200, "ok", "req_1");
	const [o] = ev("account", "own", "outcome"); assert.equal(o.status, 200); assert.equal(o.reason, "ok"); assert.equal(o.requestId, "req_1");
});

test("session.turn: token usage per response, tagged hop or work", async () => {
	const usage = (await import("../../plugins/account/turns.ts")).default, on = {};
	const pi = { on: (k, f) => (on[k] = f), getSessionName: () => "phi" };
	usage(pi);
	const ctx = { sessionManager: { getSessionId: () => "s5" } };
	on.before_agent_start({ messageType: "user", prompt: "hi" });
	on.turn_end({ message: { role: "assistant", provider: "x", model: "m", content: [{ type: "toolCall", name: "bash" }], usage: { input: 1, output: 2, totalTokens: 3 } } }, ctx);
	const [e] = ev("session", "s5", "turn"); assert.equal(e.hop, false); assert.equal(e.part, null, "envelope part untouched"); assert.equal(e.model, "m"); assert.equal(typeof e.trigger, "string"); assert.equal(e.total, 3);
});