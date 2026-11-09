// @area 4u @speed fast
// brook 11-10 ("agreed", via 4u): flatten memory into the hub about-me skill, no nesting: SKILL.md (who brook is),
// 4u.md (how 4u works), people.md (one section per person). Sessions write memory directly; every change is logged.
// Rules (AGENTS.md, CLAUDE.md, autonomy rules) still wait for his Save.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const mem = await jiti.import("../plugins/foryou/proactive-memory.ts");
const props = await jiti.import("../plugins/foryou/memory-proposals.ts");
const store = await jiti.import("../plugins/foryou/proactive-store.ts");

test("memoryHome: the real folder is the about-me skill (SKILL.md, 4u.md, people.md); PIX_ABOUT_ME overrides; tests keep <dir>/memory", () => {
	const home = mkdtempSync(join(tmpdir(), "flat-home-")), dir = join(home, ".pix", "proactive"), about = join(home, "workspace/hub/skills/about-me");
	assert.deepEqual(mem.memoryHome(dir, home), { root: about, index: join(about, "SKILL.md"), foryou: join(about, "4u.md"), people: join(about, "people.md") });
	process.env.PIX_ABOUT_ME = "/x/about"; try { assert.equal(mem.memoryHome(dir, home).people, "/x/about/people.md"); } finally { delete process.env.PIX_ABOUT_ME; }
	assert.equal(mem.memoryHome("/tmp/t", home).index, "/tmp/t/memory/SKILL.md");
});

test("memory reads the 3 files: index = SKILL.md, people = sections of people.md, 4u rules = 4u.md", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak\n- runs Kestrel\n\n## 萧然 (mentor)\n- lab mentor\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
	assert.deepEqual(mem.listCards(d).map(c => c.name), ["people/Oak", "people/萧然"]);
	assert.match(mem.readIndex(d), /PhD student/);
	assert.match(mem.memoryAll(d), /runs Kestrel[\s\S]*lab mentor/);
	writeFileSync(join(d, "inbox.jsonl"), "");
	assert.match(store.coordinatorContext(d), /be brief/, "the 4u session loads 4u.md");
});

test("the memory tool path writes directly: people/<name> -> a section in people.md, index -> SKILL.md (frontmatter kept); logged", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-w-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak\n- runs Kestrel\n\n## Noel\n- data\n");
	const now = new Date("2026-11-10T01:00:00Z");
	mem.remember(d, "people/Oak", ["First live trade Monday"], [], "mango", now);
	mem.remember(d, "people/Parker", ["design lead"], [], "4u", now);
	mem.remember(d, "index", ["Prefers tables"], [], "4u", now);
	const people = readFileSync(join(d, "memory", "people.md"), "utf8");
	assert.match(people, /## Oak\n- runs Kestrel\n- 2026-11-10: First live trade Monday \(from mango\)\n\n## Noel\n- data/);
	assert.match(people, /## Parker\n- 2026-11-10: design lead/);
	assert.ok(!existsSync(join(d, "memory", "people")), "no nested folder");
	assert.match(readFileSync(join(d, "memory", "SKILL.md"), "utf8"), /^---\nname: about-me\n---\n# brook\n- 2026-11-10: Prefers tables/);
	assert.equal(readFileSync(join(d, "memory.log"), "utf8").trim().split("\n").length, 3, "append-only log");
	assert.equal(props.listProposals(d).length, 0, "no memory proposals");
});

test("rules still need Save: memory changes are no longer proposal types; AGENTS.md and autonomy rules are", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-p-"));
	const p = props.proposeMemory(d, { by: "4u", change: { type: "rule-add", scope: "line", match: "bench", level: "prepare" } });
	assert.equal(props.listProposals(d).length, 1);
	assert.equal(props.approveProposal(d, p.id).ok, true);
	assert.equal(typeof props.moveMemory, "undefined", "the old memory move is gone");
});

test("footer: no 'Memory +N' link", () => {
	const src = readFileSync(new URL("../plugins/footer/index.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /Memory \+|memoryUnseen/);
});

test("memory-flatten script: dry run by default changes nothing; --apply builds the 3 files and moves the old folder to a timestamped backup", () => {
	const home = mkdtempSync(join(tmpdir(), "flat-mig-")), pro = join(home, "pro"), old = join(pro, "memory"), about = join(home, "about-me");
	mkdirSync(join(old, "people"), { recursive: true }); mkdirSync(join(about, "private"), { recursive: true });
	writeFileSync(join(old, "index.md"), "# 4u memory\n## About me\n- brook is a PhD student\n\n## Cards (generated; edit the cards, not this list)\n- people/Oak: x\n");
	writeFileSync(join(old, "people", "Oak.md"), "# Oak\n- runs Kestrel\n");
	writeFileSync(join(old, "foryou.md"), "# How 4u works\n- old rule\n");
	writeFileSync(join(about, "SKILL.md"), "---\nname: about-me\ndescription: d\n---\n# About brook\n");
	writeFileSync(join(about, "private", "personal-context.md"), "# Personal\n- likes tea\n");
	writeFileSync(join(pro, "memory-proposals.jsonl"), [
		{ id: "9cd28ba8", at: "x", by: "pix", change: { type: "file-write", path: join(old, "foryou.md"), text: "# How 4u works\n- new draft rule\n", tool: "write" } },
		{ id: "c7a1ed1a", at: "x", by: "pix", change: { type: "card-edit", card: "people/Noel", add: ["data sources"], remove: [] } },
	].map(x => JSON.stringify(x)).join("\n") + "\n");
	const run = (...a) => execFileSync(process.execPath, ["scripts/memory-flatten.mjs", "--pro", pro, "--about", about, "--ids", "9cd28ba8,c7a1ed1a", ...a], { encoding: "utf8" });
	const dry = run();
	assert.match(dry, /dry run/); assert.ok(existsSync(old)); assert.ok(!existsSync(join(about, "people.md")));
	const out = run("--apply");
	const skill = readFileSync(join(about, "SKILL.md"), "utf8");
	assert.match(skill, /^---\nname: about-me\ndescription: d\n---\n# About brook[\s\S]*brook is a PhD student[\s\S]*likes tea/);
	assert.doesNotMatch(skill, /## Cards/);
	assert.match(readFileSync(join(about, "4u.md"), "utf8"), /new draft rule/);
	assert.match(readFileSync(join(about, "people.md"), "utf8"), /## Oak\n- runs Kestrel[\s\S]*## Noel\n[\s\S]*data sources/);
	assert.ok(!existsSync(old)); assert.match(out, /backup: .*memory\.bak-\d/);
	assert.equal(props.listProposals(pro).length, 0, "both proposals closed");
	assert.ok(existsSync(join(about, "private", "personal-context.md")), "nothing deleted; brook removes it after review");
});
