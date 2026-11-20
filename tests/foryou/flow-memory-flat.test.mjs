// @area 4u @speed fast
// brook 11-10 ("agreed", via 4u): flatten memory into the hub about-me skill, no nesting: SKILL.md (who brook is),
// 4u.md (how 4u works), people.md (one section per person). Every change is logged.
// brook 11-10 (later): "everything added to skill or memory should be approved first, and you can automatically suggest."
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const mem = await jiti.import("../../plugins/foryou/proactive-memory.ts");
const store = await jiti.import("../../plugins/foryou/proactive-store.ts");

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

test("a memory edit, once saved: people/<name> -> a section in people.md, index -> SKILL.md (frontmatter kept); logged", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-w-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak\n- runs Kestrel\n\n## Noel\n- data\n");
	const now = new Date("2026-11-10T01:00:00Z");
	for (const [c, a, by] of [["people/Oak", "First live trade Monday", "mango"], ["people/Parker", "design lead", "4u"], ["index", "Prefers tables", "4u"]]) assert.equal(mem.saveMemoryEdit(d, c, [a], [], by, now).length, 1);
	const people = readFileSync(join(d, "memory", "people.md"), "utf8");
	assert.match(people, /## Oak\n- runs Kestrel\n- 2026-11-10: First live trade Monday \(from mango\)\n\n## Noel\n- data/);
	assert.match(people, /## Parker\n- 2026-11-10: design lead/);
	assert.ok(!existsSync(join(d, "memory", "people")), "no nested folder");
	assert.match(readFileSync(join(d, "memory", "SKILL.md"), "utf8"), /^---\nname: about-me\n---\n# brook\n- 2026-11-10: Prefers tables/);
	assert.equal(readFileSync(join(d, "memory.log"), "utf8").trim().split("\n").length, 3, "append-only log");
});

test("footer: no 'Memory +N' link", () => {
	const src = readFileSync(new URL("../../plugins/footer/index.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /Memory \+|memoryUnseen/);
});

