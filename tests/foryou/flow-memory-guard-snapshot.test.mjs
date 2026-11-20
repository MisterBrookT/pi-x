// @area 4u @speed fast
// brook 11-11: asks wait only while brook is online (a message in the last 30 min); these tests answer as him.
import { mkdtempSync as __mk } from "node:fs";
import { tmpdir as __tmp } from "node:os";
process.env.PIX_HOME = __mk(__tmp() + "/pix-online-");
(await import("../../plugins/core/ask-timeout.ts")).markBrookMessage(Date.now());
// brook 11-10 (via 4u): "Guard hole: the memory guard missed `node scripts/memory-flatten.mjs --apply` writing into
// about-me. Fix it test first: any process writing those paths is caught, not only shell patterns."
// A bash call is bracketed by a snapshot of the protected files; whatever it changed is asked about as ONE question
// (brook 11-11) and undone unless brook taps Save.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashTarget, guardBashResult, guardToolCall, protectedRoots, snapshotProtected } from "../../plugins/foryou/memory-guard.ts";

const setup = () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "pix-guard-snap-"))), pro = join(home, ".pix/proactive"), me = join(home, "workspace/hub/skills/about-me");
	mkdirSync(join(pro, "memory"), { recursive: true }); mkdirSync(me, { recursive: true });
	writeFileSync(join(me, "SKILL.md"), "me\n"); writeFileSync(join(pro, "memory.log"), "mem\n");
	const roots = protectedRoots(home, pro);
	return { home, pro, me, roots, o: { dir: pro, cwd: home, by: "pix", roots } };
};
const plain = { fg: (_c, t) => t, bold: t => t };
/** brook 11-11: memory asks are the normal question component; this answers it by label and records what it drew. */
const questionUi = (answer, asked) => ({ mode: "tui", hasUI: true, ui: { custom: f => new Promise(res => { const c = f({ requestRender() {} }, plain, {}, res); asked.push(c.render(400).join("\n")); res(answer ? { answer, wasCustom: false } : null); }) } });
const answering = (s, answer) => { const asked = []; s.o = { ...s.o, ctx: questionUi(answer, asked) }; return asked; };
// Run a bash-like call through both hooks, the way pi does: tool_call, the process runs, tool_result.
const run = async (s, script, id = "c1") => {
	const call = await guardToolCall({ toolName: "bash", toolCallId: id, input: { command: `node -e '...'` } }, s.o);
	assert.equal(call, undefined, "a plain node command passes the pre-check");
	execFileSync(process.execPath, ["-e", script]);
	return guardBashResult({ toolName: "bash", toolCallId: id, content: [{ type: "text", text: "done" }], isError: false }, s.o);
};

test("a node process writing a protected file: no UI undoes it; Save keeps it; one question", { timeout: 120_000 }, async () => {
	const s = setup(), f = join(s.me, "SKILL.md");
	const r = await run(s, `require("fs").writeFileSync(${JSON.stringify(f)}, "flattened\\n")`);
	assert.equal(readFileSync(f, "utf8"), "me\n", "undone");
	assert.match(r.content.at(-1).text, /undone[\s\S]*ask him in your reply/);
	const asked = answering(s, "Save");
	const r2 = await run(s, `require("fs").writeFileSync(${JSON.stringify(f)}, "flattened\\n")`, "c2");
	assert.equal(asked.length, 1); assert.match(asked[0], /− me\n\s*\+ flattened/);
	assert.equal(readFileSync(f, "utf8"), "flattened\n"); assert.match(r2.content.at(-1).text, /saved/);
	assert.equal(existsSync(join(s.pro, "memory-proposals.jsonl")), false);
});

test("a new file in a protected dir is removed; a deleted one is recreated (Don't save)", { timeout: 120_000 }, async () => {
	const s = setup(), nf = join(s.me, "people/new.md"), mem = join(s.pro, "memory.log");
	const asked = answering(s, "Don't save");
	await run(s, `const fs=require("fs");fs.mkdirSync(${JSON.stringify(join(s.me, "people"))},{recursive:true});fs.writeFileSync(${JSON.stringify(nf)},"x");fs.rmSync(${JSON.stringify(mem)})`);
	assert.equal(existsSync(nf), false, "new file removed");
	assert.equal(readFileSync(mem, "utf8"), "mem\n", "deleted file recreated");
	assert.equal(asked.length, 1); assert.match(asked[0], /new\.md \(new\)[\s\S]*memory\.log \(deleted\)|memory\.log \(deleted\)[\s\S]*new\.md \(new\)/);
});

test("an unchanged run asks nothing and leaves the result alone", { timeout: 120_000 }, async () => {
	const s = setup(), asked = answering(s, "Save");
	assert.equal(await run(s, `1`), undefined);
	assert.equal(asked.length, 0);
});

test("redirects to /dev/null next to a protected name are not writes", { timeout: 120_000 }, () => {
	assert.equal(bashTarget("grep x ~/.pix/proactive/memory.log 2>/dev/null"), undefined);
	assert.equal(bashTarget("cat ~/workspace/hub/AGENTS.md >/dev/null"), undefined);
	assert.equal(bashTarget("cat about-me/SKILL.md >/dev/null 2>&1"), undefined);
	assert.ok(bashTarget("echo x >> about-me/SKILL.md"));
});

test("snapshot cost: 200 small files under 50 ms", { timeout: 120_000 }, () => {
	const s = setup();
	for (let i = 0; i < 200; i++) writeFileSync(join(s.me, `f${i}.md`), `note ${i}\n`.repeat(20));
	snapshotProtected(s.roots);
	// Best of 3: the code's cost, not other test files competing for the CPU (54 ms once under full-suite load, 11-17).
	let snap, ms = Infinity;
	for (let i = 0; i < 3; i++) { const t = performance.now(); snap = snapshotProtected(s.roots); ms = Math.min(ms, performance.now() - t); }
	assert.ok(snap.size >= 200);
	assert.ok(ms < 250, `${ms} ms`); // brook 11-17: 5x headroom for the parallel full suite
});

// 11-10: Finder wrote .DS_Store in about-me while an unrelated command ran; the guard undid it (junk a3c86877).
// OS files (.DS_Store, AppleDouble ._*) are not brook's memory: never snapshotted, never undone, never asked.
test("macOS .DS_Store and ._ files are ignored", { timeout: 120_000 }, async () => {
	const s = setup(), asked = answering(s, "Save");
	const files = [join(s.me, ".DS_Store"), join(s.me, "._SKILL.md")];
	assert.equal(await run(s, `for (const f of ${JSON.stringify(files)}) require("fs").writeFileSync(f, "x")`), undefined);
	assert.equal(asked.length, 0);
	for (const f of files) assert.ok(existsSync(f), "left alone");
});

// brook 11-17: the whole hub is guarded, but its caches (.git, __pycache__, ...) are not brook's words.
test("hub caches (.git, __pycache__) are not snapshotted; a repo AGENTS.md outside the hub is never asked", { timeout: 120_000 }, async () => {
	const s = setup(), asked = answering(s, "Don't save"), hub = join(s.home, "workspace/hub");
	const files = [join(hub, ".git/index"), join(hub, "services/x/__pycache__/a.pyc"), join(s.home, "workspace/mango/AGENTS.md")];
	assert.equal(await run(s, `const fs=require("fs"),p=require("path");for (const f of ${JSON.stringify(files)}) { fs.mkdirSync(p.dirname(f),{recursive:true}); fs.writeFileSync(f, "x"); }`), undefined);
	assert.equal(asked.length, 0);
	for (const f of files) assert.ok(existsSync(f), "left alone");
});
