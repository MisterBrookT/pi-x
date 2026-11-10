// @area 4u @speed fast
// brook 11-10 (via 4u): "Guard hole: the memory guard missed `node scripts/memory-flatten.mjs --apply` writing into
// about-me. Fix it test first: any process writing those paths is caught, not only shell patterns."
// A bash call is bracketed by a snapshot of the protected files; whatever it changed is undone and becomes ONE proposal.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashTarget, guardBashResult, guardToolCall, protectedRoots, snapshotProtected } from "../plugins/foryou/memory-guard.ts";
import { approveProposal, listProposals } from "../plugins/foryou/memory-proposals.ts";

const setup = () => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "pix-guard-snap-"))), pro = join(home, ".pix/proactive"), me = join(home, "workspace/hub/skills/about-me");
	mkdirSync(join(pro, "memory"), { recursive: true }); mkdirSync(me, { recursive: true });
	writeFileSync(join(me, "SKILL.md"), "me\n"); writeFileSync(join(pro, "memory.md"), "mem\n");
	const roots = protectedRoots(home, pro);
	return { home, pro, me, roots, o: { dir: pro, cwd: home, by: "pix", roots } };
};
// Run a bash-like call through both hooks, the way pi does: tool_call, the process runs, tool_result.
const run = (s, script, id = "c1") => {
	const call = guardToolCall({ toolName: "bash", toolCallId: id, input: { command: `node -e '...'` } }, s.o);
	assert.equal(call, undefined, "a plain node command passes the pre-check");
	execFileSync(process.execPath, ["-e", script]);
	return guardBashResult({ toolName: "bash", toolCallId: id, content: [{ type: "text", text: "done" }], isError: false }, s.o);
};

test("a node process writing a protected file is undone and becomes one proposal; Save applies it", { timeout: 120_000 }, () => {
	const s = setup(), f = join(s.me, "SKILL.md");
	const r = run(s, `require("fs").writeFileSync(${JSON.stringify(f)}, "flattened\\n")`);
	assert.equal(readFileSync(f, "utf8"), "me\n", "undone");
	const ps = listProposals(s.pro);
	assert.equal(ps.length, 1);
	assert.equal(ps[0].change.type, "file-set");
	assert.deepEqual(ps[0].change.files, [{ path: f, text: "flattened\n" }]);
	assert.match(r.content.at(-1).text, new RegExp(`undone[\\s\\S]*${ps[0].id}`));
	assert.equal(approveProposal(s.pro, ps[0].id).ok, true);
	assert.equal(readFileSync(f, "utf8"), "flattened\n");
});

test("a new file in a protected dir is removed and proposed; a deleted one is recreated", { timeout: 120_000 }, () => {
	const s = setup(), nf = join(s.pro, "memory/people/new.md"), mem = join(s.pro, "memory.md");
	run(s, `const fs=require("fs");fs.mkdirSync(${JSON.stringify(join(s.pro, "memory/people"))},{recursive:true});fs.writeFileSync(${JSON.stringify(nf)},"x");fs.rmSync(${JSON.stringify(mem)})`);
	assert.equal(existsSync(nf), false, "new file removed");
	assert.equal(readFileSync(mem, "utf8"), "mem\n", "deleted file recreated");
	const [p] = listProposals(s.pro);
	assert.deepEqual(p.change.files.map(x => [x.path, x.text]).sort(), [[mem, null], [nf, "x"]].sort());
	assert.equal(approveProposal(s.pro, p.id).ok, true);
	assert.equal(readFileSync(nf, "utf8"), "x"); assert.equal(existsSync(mem), false);
});

test("an unchanged run makes no proposal and leaves the result alone", { timeout: 120_000 }, () => {
	const s = setup();
	assert.equal(run(s, `1`), undefined);
	assert.equal(listProposals(s.pro).length, 0);
});

test("redirects to /dev/null next to a protected name are not writes", { timeout: 120_000 }, () => {
	assert.equal(bashTarget("grep x ~/.pix/proactive/memory.log 2>/dev/null"), undefined);
	assert.equal(bashTarget("cat about-me/SKILL.md >/dev/null 2>&1"), undefined);
	assert.ok(bashTarget("echo x >> about-me/SKILL.md"));
});

test("snapshot cost: 200 small files under 50 ms", { timeout: 120_000 }, () => {
	const s = setup();
	for (let i = 0; i < 200; i++) writeFileSync(join(s.pro, "memory", `f${i}.md`), `note ${i}\n`.repeat(20));
	snapshotProtected(s.roots);
	const t = performance.now(); const snap = snapshotProtected(s.roots); const ms = performance.now() - t;
	assert.ok(snap.size >= 200);
	assert.ok(ms < 50, `${ms} ms`);
});

// 11-10: Finder wrote .DS_Store in about-me while an unrelated command ran; the guard undid it and proposed it (junk a3c86877).
// OS files (.DS_Store, AppleDouble ._*) are not brook's memory: never snapshotted, never undone, never proposed.
test("macOS .DS_Store and ._ files are ignored", { timeout: 120_000 }, () => {
	const s = setup();
	const files = [join(s.me, ".DS_Store"), join(s.me, "._SKILL.md")];
	assert.equal(run(s, `for (const f of ${JSON.stringify(files)}) require("fs").writeFileSync(f, "x")`), undefined);
	assert.equal(listProposals(s.pro).length, 0);
	for (const f of files) assert.ok(existsSync(f), "left alone");
});
