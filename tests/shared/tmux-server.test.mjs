// @area tools @speed commit
// brook 2026-12-25: "Give the pi-x repo its own phi.db, phi-home and tmux-server helpers, so its plugins stop importing
// phi's core for them." The guard comes along: on 2026-12-24 a test's cleanup stopped the live tmux server (14 sessions).
// Only the arguments are computed here; no tmux runs.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";

const T = { PHI_HERMETIC: "1" }, dir = mkdtempSync(join(tmpdir(), "ts-")), live = `/tmp/tmux-${process.getuid()}/phi-hub`;

test("a test process without PHI_TMUX_SOCKET is refused, whatever server it names", () => {
	assert.throws(() => tmuxServer(undefined, T), /PHI_TMUX_SOCKET is not set in a test process/);
	assert.throws(() => tmuxServer("other", T), /PHI_TMUX_SOCKET is not set in a test process/);
	const was = process.env.PHI_TMUX_SOCKET, hermetic = process.env.PHI_HERMETIC;
	try { delete process.env.PHI_TMUX_SOCKET; process.env.PHI_HERMETIC = "1"; assert.throws(() => tmuxServer(), /PHI_TMUX_SOCKET is not set/, "the process's own env by default"); }
	finally { if (was !== undefined) process.env.PHI_TMUX_SOCKET = was; if (hermetic === undefined) delete process.env.PHI_HERMETIC; }
});
test("a test process is refused a socket that may be a live server", () => {
	symlinkSync(live, join(dir, "link"));
	for (const path of [live, join(dir, "phi-hub"), `/tmp/tmux-${process.getuid()}/x`]) assert.throws(() => tmuxServer(undefined, { ...T, PHI_TMUX_SOCKET: path }), /tmux guard/, path);
	assert.throws(() => tmuxServer(live, T), /tmux guard/, "a full path as the name");
	assert.throws(() => tmuxServer(undefined, { ...T, PHI_TMUX_SOCKET: join(dir, "gone", "s") }), /folder is gone/);
	assert.throws(() => tmuxServer(undefined, { ...T, PHI_TMUX_SOCKET: "s" }), /not a full socket path/);
});
test("a test's own socket is used, and another name is a socket beside it", () => {
	const env = { ...T, PHI_TMUX_SOCKET: join(dir, "s") };
	assert.deepEqual(tmuxServer(undefined, env), ["-S", join(dir, "s")]);
	assert.deepEqual(tmuxServer("other", env), ["-S", join(dir, "other")]);
});
test("outside tests: the phi-hub server by name, or the socket that is set", () => {
	assert.equal(tmuxServer(undefined, {}).join(" "), "-L phi-hub");
	assert.equal(tmuxServer("other", {}).join(" "), "-L other");
	assert.deepEqual(tmuxServer(undefined, { PHI_TMUX_SOCKET: "/a/b" }), ["-S", "/a/b"]);
});
