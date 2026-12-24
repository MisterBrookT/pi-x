// @area health @speed commit
// brook 2026-12-19 (via tools): "/health mac names a subagent session by its brief's first words ('worker: Read
// ~/.phi/workers/v2-audit.md. You are Worker B (featur...'). Use the board's name instead (e.g. 'phi/worker-2' ...),
// falling back to the session name, then the first words."
// Rule: a session's owner name is its chat board name (live board entries, by session id, else by pid), else its session name, else its folder.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const chat = mkdtempSync(join(tmpdir(), "phi-mac-chat-"));
process.env.PHI_CHAT_DIR = chat;
const { logAdd } = await import("../../plugins/shared/phidb.ts");
const { readOwners, groupProcs, groupLine } = await import("../../plugins/health/mac.ts");
const { phiParts } = await import("../../plugins/health/phi-parts.ts");
// The Phi app supplies proc-usage rows through phiParts(); standalone health has none and owns only job shells.
const procUsage = phiParts().procUsage;

const peer = (name, o) => { const d = join(chat, name.replaceAll("/", "+")); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "me.json"), JSON.stringify({ name, cwd: "/w", at: Date.now(), status: "busy", ...o })); };

test("mac: a subagent is named by its board name 'phi/worker-2', not its brief's first words", () => {
	const now = Date.now(), brief = "worker: Read ~/.phi/workers/v2-audit.md. You are Worker B (featur...";
	// The board: phi/worker-2 (a subagent, found by session id), phi (a live entry, found by pid), an old name moved away.
	peer("phi/worker-2", { pid: process.pid, session: "s-w2", parent: "s-phi" });
	peer("phi/worker", { pid: 0, session: "s-w2", status: "gone", movedTo: "phi/worker-2" });
	peer("phi", { pid: process.ppid, session: "s-phi" });
	logAdd("proc-usage", { pid: 4242, session: "s-w2", name: brief, cwd: "/w/phi" }, now - 30_000);
	logAdd("proc-usage", { pid: process.ppid, session: "s-other", name: "pi - something", cwd: "/w/phi" }, now - 30_000);
	logAdd("proc-usage", { pid: 5151, session: "s-none", name: "kestrel", cwd: "/w/kestrel" }, now - 30_000);
	logAdd("proc-usage", { pid: 6161, cwd: "/w/docapp" }, now - 30_000);
	const names = Object.fromEntries(readOwners(now, join(chat, "no-jobs"), procUsage).map(o => [o.pid, o.name]));
	assert.equal(names[4242], "phi/worker-2", "a subagent: its board name, by session id");
	assert.equal(names[process.ppid], "phi", "a live board entry with that pid");
	assert.equal(names[5151], "kestrel", "no board entry: the session name");
	assert.equal(names[6161], "docapp", "no name: the folder");
	const g = groupProcs([{ pid: 4242, ppid: 1, cpu: 42, rssKb: 600_000, comm: "node" }, { pid: 4243, ppid: 4242, cpu: 1, rssKb: 1000, comm: "chrome-headless-shell" }], readOwners(now, join(chat, "no-jobs"), procUsage));
	assert.deepEqual(readOwners(now, join(chat, "no-jobs")), [], "without Phi: no proc-usage rows, so no session owners");
	assert.match(groupLine(g[0]), /^phi\/worker-2 \(session\): 2 processes/);
});
