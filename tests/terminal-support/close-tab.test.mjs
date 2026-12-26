// @area ui-mac @speed commit
// @passes-on-base it only allows phi to delete otty-sync.ts, and phi still has the file
// brook 11-08: when a Pi exits (/quit, crash), its Otty tab closes too; the sidebar shows only live Pis.
import test from "node:test";
import assert from "node:assert/strict";
import { closeOwnPaneLater } from "../../plugins/terminal-support/close-tab.ts";

const quitTail = "──────\n~/workspace/mango   remote on\n59.2%/200k   claude-opus-5-5 low fast\nTo resume this session: pi --session loop-546a09e3\nworkspace/mango (base) ";
const crashTail = "──────\n~/workspace/tools/phi (main)\n↑1.8M ↓855k R168M W8.2M CH99.7% $93.088 86.8%/200k (auto)      (phi-auto) auto • low → claude\nphi  main (base) is 📦 v0.7.2\n";
const shellTail = "~/w/t/phi\n$ ls\nREADME.md package.json\nphi  main (base) is 📦 v0.7.2\n";

test("/quit closes its own pane, detached, a moment later", () => {
	const calls = [];
	assert.equal(closeOwnPaneLater("p_1a1b_2b", "otty", (c, a) => calls.push([c, a])), true);
	assert.match(calls[0][1][1], /sleep 1; otty pane close p_1a1b_2b --force -y/);
	assert.equal(closeOwnPaneLater(undefined, "otty", () => calls.push(1)), false, "not in Otty: nothing");
	assert.equal(closeOwnPaneLater("p_x; rm -rf /", "otty", () => calls.push(1)), false, "odd id: nothing");
});

// 4u 11-13: the crashed pane stayed open for a second reason: the hub runs as a service with no `otty` on PATH, so its
// sweep (and the reopen after a restart) failed quietly on every call since 11-09.
test("a service without otty on PATH uses the app's own CLI; the hub's Otty calls all go through that choice", async () => {
	const { ottyCli, ottyAppCli } = await import("../../plugins/core/launch.ts");
	const { existsSync, readFileSync } = await import("node:fs");
	const path = process.env.PATH;
	try { process.env.PATH = "/usr/bin:/bin"; assert.equal(ottyCli(), ottyAppCli); } finally { process.env.PATH = path; }
	// phi is dropping otty-sync.ts; until then it is checked too.
	for (const f of ["plugins/remote/mac/otty-sync.ts", "plugins/remote/mac/reopen.ts"].filter(f => !f.endsWith("otty-sync.ts") || existsSync(f))) assert.doesNotMatch(readFileSync(f, "utf8"), /run\("otty"/, f);
});
