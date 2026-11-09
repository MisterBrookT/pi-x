// @area 4u @speed fast
// Guard D: an agent's write/edit/bash to memory, AGENTS.md or about-me becomes a proposal, never a write.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashTarget, guardToolCall, isProtected, protectedRoots } from "../plugins/foryou/memory-guard.ts";
import { approveProposal, listProposals } from "../plugins/foryou/memory-proposals.ts";

const setup = () => {
	const home = mkdtempSync(join(tmpdir(), "pix-guard-")), pro = join(home, ".pix/proactive"), hub = join(home, "workspace/hub");
	mkdirSync(join(pro, "memory"), { recursive: true }); mkdirSync(join(hub, "skills/about-me"), { recursive: true }); mkdirSync(join(home, ".pi/agent/skills"), { recursive: true });
	writeFileSync(join(hub, "AGENTS.md"), "# rules\nold\n"); writeFileSync(join(hub, "skills/about-me/SKILL.md"), "me\n");
	symlinkSync(join(hub, "AGENTS.md"), join(home, ".pi/agent/AGENTS.md")); symlinkSync(join(hub, "skills/about-me"), join(home, ".pi/agent/skills/about-me"));
	return { home, pro, hub, roots: protectedRoots(home, pro), o: (cwd = home) => ({ dir: pro, cwd, by: "pix", roots: protectedRoots(home, pro) }) };
};

test("protected: memory folder, rules, any AGENTS.md, about-me, also through symlinks; other files are not", () => {
	const s = setup();
	for (const p of [join(s.pro, "memory/index.md"), join(s.pro, "autonomy-rules.json"), join(s.hub, "AGENTS.md"), join(s.home, ".pi/agent/AGENTS.md"), join(s.home, ".pi/agent/skills/about-me/SKILL.md"), join(s.home, "proj/AGENTS.md"), join(s.pro, "memory/people/new.md")]) assert.ok(isProtected(p, s.roots), p);
	for (const p of [join(s.home, "proj/src/a.ts"), join(s.pro, "inbox.jsonl"), join(s.hub, "skills/dev/SKILL.md")]) assert.equal(isProtected(p, s.roots), false, p);
});

test("write and edit become proposals; nothing is written; Save applies the exact result", () => {
	const s = setup(), agents = join(s.hub, "AGENTS.md");
	const w = guardToolCall({ toolName: "write", input: { path: "~/.pi/agent/skills/about-me/SKILL.md".replace("~", s.home), content: "new me\n" } }, s.o());
	assert.equal(w.block, true); assert.match(w.reason, /Proposed for him as \w+[\s\S]*continue your work/);
	const e = guardToolCall({ toolName: "edit", input: { path: ".pi/agent/AGENTS.md", edits: [{ oldText: "old", newText: "new" }] } }, s.o(s.home));
	assert.equal(e.block, true);
	assert.equal(readFileSync(agents, "utf8"), "# rules\nold\n", "not written");
	const [pw, pe] = listProposals(s.pro);
	assert.equal(pe.change.path, realpathSync(agents), "symlink resolved to the real file"); assert.equal(pe.change.text, "# rules\nnew\n");
	assert.equal(approveProposal(s.pro, pe.id).ok, true);
	assert.equal(readFileSync(agents, "utf8"), "# rules\nnew\n");
	assert.equal(approveProposal(s.pro, pw.id).ok, true);
	assert.equal(readFileSync(join(s.hub, "skills/about-me/SKILL.md"), "utf8"), "new me\n");
});

test("Save refuses a stale proposal: the file changed after it was proposed", () => {
	const s = setup(), agents = join(s.hub, "AGENTS.md");
	guardToolCall({ toolName: "write", input: { path: agents, content: "agent version\n" } }, s.o());
	writeFileSync(agents, "brook edited by hand\n");
	const r = approveProposal(s.pro, listProposals(s.pro)[0].id);
	assert.equal(r.ok, false); assert.match(r.note, /changed since/);
	assert.equal(readFileSync(agents, "utf8"), "brook edited by hand\n");
	assert.equal(listProposals(s.pro).length, 1, "kept open for brook to decide");
});

test("an edit that does not apply is not proposed", () => {
	const s = setup();
	const r = guardToolCall({ toolName: "edit", input: { path: join(s.hub, "AGENTS.md"), edits: [{ oldText: "missing", newText: "x" }] } }, s.o());
	assert.equal(r.block, true); assert.match(r.reason, /not proposed/);
	assert.equal(listProposals(s.pro).length, 0);
});

test("bash: changes to protected files are proposed (not run); reads and other files pass", () => {
	for (const c of ["echo x >> ~/workspace/hub/AGENTS.md", "sed -i '' s/a/b/ AGENTS.md", "cp new.md ~/.pix/proactive/memory/index.md", "python3 -c \"open('AGENTS.md','w').write('x')\"", "tee -a skills/about-me/SKILL.md", "rm ~/.pix/proactive/autonomy-rules.json"]) assert.ok(bashTarget(c), c);
	for (const c of ["cat AGENTS.md", "rg -n rest ~/.pix/proactive/memory", "grep x skills/about-me/SKILL.md", "echo x > notes.txt", "git log AGENTS.md"]) assert.equal(bashTarget(c), undefined, c);
	const s = setup();
	const r = guardToolCall({ toolName: "bash", input: { command: "echo rule >> AGENTS.md" } }, s.o(s.hub));
	assert.equal(r.block, true);
	assert.equal(readFileSync(join(s.hub, "AGENTS.md"), "utf8"), "# rules\nold\n");
	assert.match(approveProposal(s.pro, listProposals(s.pro)[0].id).note, /not run/);
	assert.equal(guardToolCall({ toolName: "write", input: { path: join(s.home, "proj/a.ts"), content: "x" } }, s.o()), undefined);
	assert.equal(guardToolCall({ toolName: "read", input: { path: join(s.hub, "AGENTS.md") } }, s.o()), undefined);
});

test("the 4u plugin installs the guard on tool_call in every session", async () => {
	const { createJiti } = await import("jiti"); const jiti = createJiti(import.meta.url);
	const forYou = (await jiti.import("../plugins/foryou/index.ts")).default;
	const s = setup(), h = {};
	const pi = new Proxy({ on: (n, f) => { (h[n] ??= []).push(f); }, registerTool() {}, registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, events: { on() {}, emit() {} }, getSessionName: () => "news-infra" }, { get: (t, k) => k in t ? t[k] : () => {} });
	forYou(pi, { dir: s.pro });
	const results = h.tool_call.map(f => f({ toolName: "write", input: { path: join(s.hub, "AGENTS.md"), content: "x" } }, { cwd: s.home, sessionManager: { getSessionName: () => "news-infra" } })).filter(Boolean);
	assert.equal(results.length, 1); assert.equal(results[0].block, true);
	assert.equal(listProposals(s.pro)[0].by, "news-infra");
	assert.equal(readFileSync(join(s.hub, "AGENTS.md"), "utf8"), "# rules\nold\n");
});

test("proposal rows show a file write as the lines it adds and removes", async () => {
	const { proposalRows, lineDiff } = await import("../plugins/foryou/memory-proposal-rows.ts");
	assert.equal(lineDiff("a\nb\n", "a\nc\n"), "- b\n+ c");
	const s = setup();
	guardToolCall({ toolName: "edit", input: { path: join(s.hub, "AGENTS.md"), edits: [{ oldText: "old", newText: "Rest from 20:00" }] } }, s.o());
	const [r] = proposalRows(s.pro);
	assert.equal(r.text, "- old\n+ Rest from 20:00"); assert.match(r.target, /AGENTS\.md$/);
});
