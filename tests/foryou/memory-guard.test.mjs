// @area 4u @speed fast
// brook 11-11: asks wait only while brook is online (a message in the last 30 min); these tests answer as him.
import { mkdtempSync as __mk } from "node:fs";
import { tmpdir as __tmp } from "node:os";
process.env.PIX_HOME = __mk(__tmp() + "/pix-online-");
(await import("../../plugins/core/ask-timeout.ts")).markBrookMessage(Date.now());
// Guard D: an agent's write/edit/bash to memory, rule files or about-me is asked first (brook 11-11); no UI blocks it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashTarget, guardToolCall, isProtected, protectedRoots } from "../../plugins/foryou/memory-guard.ts";

const plain = { fg: (_c, t) => t, bold: t => t };
/** brook 11-11: memory asks are the normal question component; this answers it by label and records what it drew. */
const questionUi = (answer, asked) => ({ mode: "tui", hasUI: true, ui: { custom: f => new Promise(res => { const c = f({ requestRender() {} }, plain, {}, res); asked.push(c.render(100).join("\n")); res(answer ? { answer, wasCustom: false } : null); }) } });
const setup = () => {
	const home = mkdtempSync(join(tmpdir(), "pix-guard-")), pro = join(home, ".pix/proactive"), hub = join(home, "workspace/hub");
	mkdirSync(join(pro, "memory"), { recursive: true }); mkdirSync(join(hub, "skills/about-me"), { recursive: true }); mkdirSync(join(home, ".pi/agent/skills"), { recursive: true });
	writeFileSync(join(hub, "AGENTS.md"), "# rules\nold\n"); writeFileSync(join(hub, "skills/about-me/SKILL.md"), "me\n");
	symlinkSync(join(hub, "AGENTS.md"), join(home, ".pi/agent/AGENTS.md")); symlinkSync(join(hub, "skills/about-me"), join(home, ".pi/agent/skills/about-me"));
	return { home, pro, hub, roots: protectedRoots(home, pro), o: (cwd = home) => ({ dir: pro, cwd, by: "pix", roots: protectedRoots(home, pro) }) };
};

// brook 11-17: "not every agents.md need review by me, i just care about things in our hub."
test("protected: all of the hub (rules, skills, about-me incl. 4u.md), also through symlinks, plus memory.log; a repo AGENTS.md is not", () => {
	const s = setup();
	for (const p of [join(s.hub, "AGENTS.md"), join(s.home, ".pi/agent/AGENTS.md"), join(s.home, ".pi/agent/skills/about-me/SKILL.md"), join(s.hub, "skills/about-me/4u.md"), join(s.hub, "skills/about-me/people.md"), join(s.hub, "skills/dev/SKILL.md"), join(s.pro, "memory.log")]) assert.ok(isProtected(p, s.roots), p);
	for (const p of [join(s.home, "proj/src/a.ts"), join(s.home, "proj/AGENTS.md"), join(s.home, "workspace/mango/kestrel/AGENTS.md"), join(s.home, "proj/CLAUDE.md"), join(s.pro, "inbox.jsonl"), join(s.pro, "memory.md"), join(s.pro, "memory/index.md"), join(s.hub, ".git/index"), join(s.hub, "services/x/__pycache__/a.pyc")]) assert.equal(isProtected(p, s.roots), false, p);
});

test("write and edit with no UI are blocked and nothing is written", async () => {
	const s = setup(), agents = join(s.hub, "AGENTS.md");
	const w = await guardToolCall({ toolName: "write", input: { path: "~/.pi/agent/skills/about-me/SKILL.md".replace("~", s.home), content: "new me\n" } }, s.o());
	assert.equal(w.block, true); assert.match(w.reason, /ask brook in your reply/i);
	const e = await guardToolCall({ toolName: "edit", input: { path: ".pi/agent/AGENTS.md", edits: [{ oldText: "old", newText: "new" }] } }, s.o(s.home));
	assert.equal(e.block, true);
	assert.equal(readFileSync(agents, "utf8"), "# rules\nold\n", "not written");
	assert.equal(existsSync(join(s.pro, "memory-proposals.jsonl")), false, "nothing queued");
});

test("an edit that does not apply is not asked", async () => {
	const s = setup();
	const r = await guardToolCall({ toolName: "edit", input: { path: join(s.hub, "AGENTS.md"), edits: [{ oldText: "missing", newText: "x" }] } }, s.o());
	assert.equal(r.block, true); assert.match(r.reason, /was not asked/);
});

test("bash: changes to protected files are asked first (blocked with no UI); reads and other files pass", async () => {
	for (const c of ["echo x >> ~/workspace/hub/AGENTS.md", "cp new.md ~/.pi/agent/AGENTS.md", "python3 -c \"open('/Users/x/workspace/hub/skills/dev/SKILL.md','w').write('x')\"", "tee -a skills/about-me/SKILL.md", "rm ~/.pix/proactive/memory.log"]) assert.ok(bashTarget(c), c);
	// brook 11-17: a repo's AGENTS.md is a normal file.
	for (const c of ["sed -i '' s/a/b/ AGENTS.md", "echo x >> ~/workspace/mango/kestrel/AGENTS.md", "cp new.md ~/.pix/proactive/memory/index.md"]) assert.equal(bashTarget(c), undefined, c);
	for (const c of ["cat AGENTS.md", "rg -n rest ~/.pix/proactive/memory", "grep x skills/about-me/SKILL.md", "echo x > notes.txt", "git log AGENTS.md"]) assert.equal(bashTarget(c), undefined, c);
	const s = setup();
	const r = await guardToolCall({ toolName: "bash", input: { command: `echo rule >> ${join(s.hub, "AGENTS.md")}`.replace(s.home, "~") } }, s.o(s.hub));
	assert.equal(r.block, true);
	assert.equal(readFileSync(join(s.hub, "AGENTS.md"), "utf8"), "# rules\nold\n");
	assert.equal(await guardToolCall({ toolName: "write", input: { path: join(s.home, "proj/a.ts"), content: "x" } }, s.o()), undefined);
	assert.equal(await guardToolCall({ toolName: "read", input: { path: join(s.hub, "AGENTS.md") } }, s.o()), undefined);
});

test("the 4u plugin installs the guard on tool_call in every session", async () => {
	const { createJiti } = await import("jiti"); const jiti = createJiti(import.meta.url);
	const forYou = (await jiti.import("../../plugins/foryou/index.ts")).default;
	const s = setup(), h = {};
	const pi = new Proxy({ on: (n, f) => { (h[n] ??= []).push(f); }, registerTool() {}, registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, events: { on() {}, emit() {} }, getSessionName: () => "news-infra" }, { get: (t, k) => k in t ? t[k] : () => {} });
	forYou(pi, { dir: s.pro });
	const asked = [];
	const ctx = { ...questionUi("Don't save", asked), cwd: s.home, sessionManager: { getSessionName: () => "news-infra" } };
	const home = process.env.HOME; process.env.HOME = s.home; // the plugin guards the real ~/workspace/hub
	const results = (await Promise.all(h.tool_call.map(f => f({ toolName: "write", input: { path: join(s.hub, "AGENTS.md"), content: "x" } }, ctx)))).filter(Boolean);
	process.env.HOME = home;
	assert.equal(results.length, 1); assert.equal(results[0].block, true);
	assert.match(asked[0], /news-infra wants to change/);
	assert.equal(readFileSync(join(s.hub, "AGENTS.md"), "utf8"), "# rules\nold\n");
});

test("lineDiff shows the lines a write adds and removes", async () => {
	const { lineDiff } = await import("../../plugins/foryou/memory-ask.ts");
	assert.equal(lineDiff("a\nb\n", "a\nc\n"), "- b\n+ c");
});
