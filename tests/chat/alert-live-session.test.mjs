// @area chat @speed commit
// @passes-on-base guards da87922 (12-20), which had no test: an alert started a second Pi for a session that was still running.
// The board can call a session gone while its Pi still runs in tmux. An alert for it then waits in its inbox; no second Pi is started.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTmux } from "../helpers/tmux-socket.mjs";
import { deliverAlert } from "../../plugins/chat/alert.ts";

const { tmux } = testTmux(test, "phi-hub"); // the name alert.ts looks under; here a socket of this test
test("an alert for a session the board calls gone, but whose Pi still runs, starts no second one", { skip: spawnSync("tmux", ["-V"]).status !== 0 }, async () => {
	const root = mkdtempSync(join(tmpdir(), "alert-live-")), starts = [], launch = async (_cwd, id) => { starts.push(id); };
	for (const name of ["runs", "sleeps"]) { mkdirSync(join(root, name, "inbox"), { recursive: true }); writeFileSync(join(root, name, "me.json"), JSON.stringify({ name, cwd: "/tmp", pid: 0, session: `id-${name}`, at: 1, status: "gone" })); }
	tmux("new-session", "-d", "-s", "runs", "sh -c 'sleep 60; : pi --session id-runs'");
	const alert = to => deliverAlert({ to, from: "health", key: "disk", text: "full" }, { root, launch });
	await assert.rejects(alert("runs"), /already has a live Pi/);
	assert.equal((await alert("sleeps")).started, true);
	assert.deepEqual(starts, ["id-sleeps"]);
	assert.equal(readdirSync(join(root, "runs", "inbox")).length, 1, "the alert waits for the running one");
});
