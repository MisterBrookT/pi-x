// @area 4u @speed fast
// brook 11-10 (via 4u): "remove autonomy rules … everything added to skill or memory should be approved first, and you
// can automatically suggest." And the generated "Cards" list should be called "People".
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../plugins/foryou/index.ts";
import { coordinatorContext } from "../plugins/foryou/proactive-store.ts";
import { approveProposal, listProposals } from "../plugins/foryou/memory-proposals.ts";

const fixture = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-noauto-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "people.md"), "# People\n\n## Oak (mentor)\n- runs Kestrel\n\n## Noel\n- data sources\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
	writeFileSync(join(d, "inbox.jsonl"), "");
	return d;
};
function fakePi() {
	const handlers = {}, tools = new Map();
	return { handlers, tools, registerShortcut() {}, registerCommand() {}, registerMarkdownTransformer() {}, registerMessageRenderer() {}, sendMessage() {}, appendEntry() {},
		events: { on() { return () => {}; }, emit() {} }, registerTool: t => tools.set(t.name, t), getActiveTools: () => [], setActiveTools() {}, getAllTools: () => [...tools.values()], on: (e, h) => { (handlers[e] ??= []).push(h); } };
}
const text = r => r.content[0].text;

test("no autonomy rules: not in the 4u prompt, no loops 'rule' action, no rule proposals, no autonomy-rules.json anywhere", () => {
	const d = fixture();
	const ctx = coordinatorContext(d);
	assert.doesNotMatch(ctx, /Autonomy rules|autonomy-rules|action "rule"|loops "rule"/);
	const pi = fakePi(); register(pi, { dir: d, sessions: async () => [] });
	assert.ok(!pi.tools.get("loops").parameters.properties.action.enum.includes("rule"));
	const src = readdirSync(new URL("../plugins/foryou/", import.meta.url)).filter(f => f.endsWith(".ts")).map(f => readFileSync(new URL(`../plugins/foryou/${f}`, import.meta.url), "utf8")).join("\n");
	assert.doesNotMatch(src, /autonomy-rules\.json|rule-add|rule-remove|rulesForPrompt|addRule\(/);
});

test("the generated list is '## People': one line per person in people.md; no 'card' words for memory in the prompt", () => {
	const ctx = coordinatorContext(fixture());
	assert.match(ctx, /## People \(generated[^\n]*\n- Oak: runs Kestrel\n- Noel: data sources/);
	assert.doesNotMatch(ctx, /## Cards|card=|people\/<name>|people\/Oak|### Card /);
	assert.match(ctx, /target=person/);
});

test("memory tool and loops remember only propose (file-write with base); Save applies and logs to memory.log; old card= still works", async () => {
	const d = fixture(), people = join(d, "memory", "people.md"), before = readFileSync(people, "utf8");
	const pi = fakePi(); register(pi, { dir: d, sessions: async () => [] });
	const mem = [...pi.tools.values()].find(t => t.label === "Memory");
	const r1 = text(await mem.execute("x", { target: "person", person: "Oak", add: ["First live trade Monday"] }, undefined, undefined, {}));
	assert.match(r1, /^Proposed [a-f0-9]{8}; brook approves in 4u/);
	assert.equal(readFileSync(people, "utf8"), before, "nothing written");
	assert.ok(!existsSync(join(d, "memory.log")));
	const [p] = listProposals(d);
	assert.equal(p.change.type, "file-write"); assert.equal(p.change.path, people); assert.ok(p.change.base);
	assert.match(p.change.text, /## Oak \(mentor\)\n- runs Kestrel\n- \d{4}-\d{2}-\d{2}: First live trade Monday/);
	assert.equal(approveProposal(d, p.id).ok, true);
	assert.match(readFileSync(people, "utf8"), /First live trade Monday/);
	assert.match(readFileSync(join(d, "memory.log"), "utf8"), /people\/Oak \+ .*First live trade Monday/, "logged on Save");
	assert.match(text(await mem.execute("x", { card: "index", add: ["Prefers tables"] }, undefined, undefined, {})), /^Proposed /, "old card= accepted");
	const loops = pi.tools.get("loops");
	assert.match(text(await loops.execute("x", { action: "remember", target: "4u", add: ["Finish the thread first"] })), /^Proposed [a-f0-9]{8}; brook approves in 4u/);
	assert.match(text(await loops.execute("x", { action: "remember", card: "people/Parker", add: ["design lead"] })), /^Proposed /);
	assert.doesNotMatch(readFileSync(join(d, "memory", "4u.md"), "utf8"), /Finish the thread/);
	assert.equal(listProposals(d).length, 3);
});

test("daemon: judge edits and the weekly tidy propose, never write", () => {
	const src = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.doesNotMatch(src, /\bremember\(|writeCard\(/);
	assert.match(src, /proposeMemoryEdit\(/); assert.match(src, /proposeCardText\(/);
});
