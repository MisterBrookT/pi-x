// @area ui-mac @speed commit
// brook 11-08: when a Pi exits (/quit, crash), its Otty tab closes too; the sidebar shows only live Pis.
import test from "node:test";
import assert from "node:assert/strict";
import { closeOwnPaneLater, deadPiPane } from "../../plugins/terminal-support/close-tab.ts";

const quitTail = "──────\n~/workspace/mango   remote on\n59.2%/200k   claude-opus-5-5 low fast\nTo resume this session: pi --session loop-546a09e3\nworkspace/mango (base) ";
const crashTail = "──────\n~/workspace/tools/phi (main)\n↑1.8M ↓855k R168M W8.2M CH99.7% $93.088 86.8%/200k (auto)      (phi-auto) auto • low → claude\nphi  main (base) is 📦 v0.7.2\n";
const shellTail = "~/w/t/phi\n$ ls\nREADME.md package.json\nphi  main (base) is 📦 v0.7.2\n";

test("a pane whose last lines are Pi's (resume hint or footer) and has no agent is dead; a running Pi or a shell is not", () => {
	assert.equal(deadPiPane({ agent: "" }, quitTail), true);
	assert.equal(deadPiPane({ agent: "" }, crashTail), true);
	const autoRow = p => `──────\n${p}\nphi  main (base)\n`; // only Auto's name tells
	for (const p of ["(phi-auto) auto", "(pi-auto) auto"]) assert.equal(deadPiPane({ agent: "" }, autoRow(p)), true, p);
	assert.equal(deadPiPane({ agent: "Pi" }, quitTail), false, "a live Pi");
	assert.equal(deadPiPane({ agent: "" }, shellTail), false, "plain shell work");
	assert.equal(deadPiPane({ agent: "" }, quitTail + "\n$ git status\nOn branch main\nnothing to commit\n$ ls\na b c\n$ pwd\n/x\n"), false, "brook used the shell after Pi");
});

// 4u 11-13: the real tail of the 11-12 23:16 crash (pane p_1a1c8a81364_6), which stayed open: a long stack, Pi's two notes, the prompt.
test("a crashed Pi's pane is dead: the crash note counts, however long the stack before it", () => {
	const stack = Array.from({ length: 40 }, (_, i) => `    at frame${i} (file:///opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/chunks/chunk-44DLKSKE.js:731:${i})`).join("\n");
	const crashed = `Error: stale ctx\n${stack}\n    at Pipe.onStreamRead (node:internal/stream_base_commons:189:23)\n\nA stack frame came from loaded extension \`../../workspace/tools/phi\`, which may be involved. Try disabling it with \`pi config\`, or run \`pi -ne\` to confirm.\nTo report this crash: run \`pi -r\` to resume the session, then run /bug. The crash details are attached automatically.\n\nworkspace/mango (base) \n\n\n`;
	assert.equal(deadPiPane({ agent: "" }, crashed), true);
	assert.equal(deadPiPane({ agent: "Pi" }, crashed), false, "a Pi runs there again");
	assert.equal(deadPiPane({ agent: "" }, crashed + "$ git status\nOn branch main\nnothing to commit\n$ ls\na b c\n$ pwd\n/x\n"), false, "brook used the shell after the crash");
});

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
	const { readFileSync } = await import("node:fs");
	const path = process.env.PATH;
	try { process.env.PATH = "/usr/bin:/bin"; assert.equal(ottyCli(), ottyAppCli); } finally { process.env.PATH = path; }
	for (const f of ["plugins/remote/mac/otty-sync.ts", "plugins/remote/mac/reopen.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /run\("otty"/, f);
});
