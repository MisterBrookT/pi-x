// @area chat @speed commit
// 2026-12-26: every chat send read the whole session file of each open session (357 MB) for the id in its first line, and a
// session short of memory died in it. The file here is 3 GB, which Node cannot read whole: only a reader of its start finds the id.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testTmux } from "../helpers/tmux-socket.mjs";
import { livePiPid } from "../../plugins/chat/live-session-id.ts";
import { tmuxServer } from "../../plugins/shared/tmux-server.ts";

const { tmux } = testTmux(test, "phi-hub");
test("a running Pi is found by its session file without reading the whole file", { skip: spawnSync("tmux", ["-V"]).status !== 0 }, async () => {
	const dir = mkdtempSync(join(tmpdir(), "large-")), file = join(dir, "s.jsonl");
	writeFileSync(file, `${JSON.stringify({ type: "session", id: "big", cwd: dir })}\n`);
	truncateSync(file, 3 * 2 ** 30); // sparse: takes no space on disk
	tmux("new-session", "-d", "-s", "big", `sh -c 'sleep 60; : pi --session ${file}'`);
	assert.ok(await livePiPid("big", tmuxServer()) > 0);
	assert.equal(await livePiPid("other", tmuxServer()), undefined);
});
