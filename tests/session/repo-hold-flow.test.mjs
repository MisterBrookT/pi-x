// @area tools @speed commit
// Provider-free runtime proof: repoHold checks a fresh hand-start, but ignores reload and release restarts.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piSession } from "../helpers/pi-session.mjs";
import repoHold from "../../plugins/session/repo-hold.ts";

test("repo gate is reload and release-flip safe in a real Pi session", { timeout: 30000 }, async t => {
	const home = mkdtempSync(join(tmpdir(), "phi-repo-hold-"));
	process.env.PHI_HOME = home;
	const seen = [];
	const extension = pi => {
		repoHold(pi);
		pi.on("session_start", e => seen.push({ reason: e.reason, restarting: process.env.PHI_RESTARTING === "1" }));
	};
	const h = await piSession(t, () => ({ content: [{ type: "text", text: "unused" }] }), { extensions: [extension] });
	assert.equal(seen.length, 1, "fresh session_start ran");
	assert.equal(seen[0].reason, "startup");
	await h.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
	await h.session.reload();
	assert.equal(seen.at(-1).reason, "reload", "reload is observed");
	process.env.PHI_RESTARTING = "1";
	await h.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
	await h.session.reload();
	assert.deepEqual(seen.at(-1), { reason: "reload", restarting: true }, "release flip is observed without invoking the gate");
	delete process.env.PHI_RESTARTING;
	writeFileSync(join(home, "proof"), "session stayed alive");
});
