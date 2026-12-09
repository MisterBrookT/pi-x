// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 ("agreed", via 4u): flatten memory into the hub about-me skill, no nesting: SKILL.md (who brook is),
// 4u.md (how 4u works). brook 12-01: people moved to the foryou.db people table (tests/foryou/people.test.mjs). Every change is logged.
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

test("memoryHome: the real folder is the about-me skill (SKILL.md, 4u.md; no people.md); PHI_ABOUT_ME overrides; tests keep <dir>/memory", () => {
	const home = mkdtempSync(join(tmpdir(), "flat-home-")), dir = join(home, ".phi", "proactive"), about = join(home, "workspace/hub/skills/about-me");
	assert.deepEqual(mem.memoryHome(dir, home), { root: about, index: join(about, "SKILL.md"), foryou: join(about, "4u.md") });
	process.env.PHI_ABOUT_ME = "/x/about"; try { assert.equal(mem.memoryHome(dir, home).index, "/x/about/SKILL.md"); } finally { delete process.env.PHI_ABOUT_ME; }
	assert.equal(mem.memoryHome("/tmp/t", home).index, "/tmp/t/memory/SKILL.md");
});

test("memory reads 2 files: index = SKILL.md, 4u rules = 4u.md; a people.md left behind is not read", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n\n## People (generated from people.md; edit people.md, not this list)\n- Oak: old\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak\n- runs Kestrel\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
	assert.match(mem.readIndex(d), /PhD student/);
	const m = mem.memoryForPrompt(d, { msgs: [{ id: "1", time: "", sender: "Oak", text: "hi" }] });
	assert.match(m, /PhD student/);
	assert.doesNotMatch(m, /runs Kestrel|Oak: old/, "people come from the table only; the old generated list is cut");
	assert.equal(typeof mem.listCards, "undefined");
		assert.match(store.coordinatorContext(d), /be brief/, "the 4u session loads 4u.md");
});

test("a memory edit, once saved: index -> SKILL.md (frontmatter kept), 4u -> 4u.md; people/<name> is not a card; logged", () => {
	const d = mkdtempSync(join(tmpdir(), "flat-w-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n");
	const now = new Date("2026-11-10T01:00:00Z");
	assert.equal(mem.saveMemoryEdit(d, "index", ["Prefers tables"], [], "4u", now).length, 1);
	assert.equal(mem.saveMemoryEdit(d, "4u", ["Be brief"], [], "4u", now).length, 1);
	assert.equal(mem.saveMemoryEdit(d, "people/Parker", ["design lead"], [], "4u", now).length, 0);
	assert.ok(!existsSync(join(d, "memory", "people.md")));
	assert.match(readFileSync(join(d, "memory", "SKILL.md"), "utf8"), /^---\nname: about-me\n---\n# brook\n- 2026-11-10: Prefers tables/);
	assert.equal(readFileSync(join(d, "memory.log"), "utf8").trim().split("\n").length, 2, "append-only log");
});

test("footer: no 'Memory +N' link", () => {
	const src = readFileSync(new URL("../../plugins/footer/index.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /Memory \+|memoryUnseen/);
});

