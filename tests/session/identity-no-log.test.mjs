// @area tools @speed commit
// tools 2026-12-25: phi will write the session events (~/.phi/state/events/session), so a restart must also work when that log is
// missing or empty: the role and folder come from the session file, the parent from the links brook set, else there is none.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "identity-no-log-")), events = process.env.STATE_EVENTS = join(dir, "events"), sessions = join(dir, "sessions");
process.env.PHI_HOME = join(dir, "phi");
process.env.PI_CODING_AGENT_SESSION_DIR = sessions;
mkdirSync(join(sessions, "project"), { recursive: true });
const file = join(sessions, "project/date_s1.jsonl");
writeFileSync(file, [{ type: "session", id: "s1", cwd: "/work" }, { type: "custom", customType: "phi-agent", data: { role: "meta" } }].map(e => JSON.stringify(e)).join("\n"));
const { savedIdentity } = await import("../../plugins/session/restart.ts"), { kvSet } = await import("../../plugins/shared/phidb.ts");
const alone = { role: "meta", parent: undefined, file, cwd: "/work" }, log = join(events, "session/s1.jsonl");

test("a session is found without its event log; the log only adds the parent", async () => {
	assert.deepEqual(await savedIdentity("s1"), alone, "no folder");
	mkdirSync(join(events, "session"), { recursive: true });
	assert.deepEqual(await savedIdentity("s1"), alone, "empty folder");
	writeFileSync(log, "");
	assert.deepEqual(await savedIdentity("s1"), alone, "empty file");
	writeFileSync(log, JSON.stringify({ v: 1, ts: 1, event: "started", parent: "lead" }) + "\n");
	assert.equal((await savedIdentity("s1")).parent, "lead");
	kvSet("session-parents", { s1: "set-by-hand" });
	assert.equal((await savedIdentity("s1")).parent, "set-by-hand", "a link set by hand wins");
});
