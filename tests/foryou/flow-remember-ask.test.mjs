// @area 4u @speed fast
// brook 11-11: asks wait only while brook is online (a message in the last 30 min); these tests answer as him.
import { mkdtempSync as __mk } from "node:fs";
import { tmpdir as __tmp } from "node:os";
process.env.PIX_HOME = __mk(__tmp() + "/pix-online-");
(await import("../../plugins/core/ask-timeout.ts")).markBrookMessage(Date.now());
// brook, 2026-11-11: "change the 4u memory adding approach, not in 4u, instead, they should just as a normal question.
// you know. so that i can decide instantly. this make whole thing more simple."
// remember (and the memory guard) ask brook right away in the calling session: Save writes, Don't save writes nothing.
// With no UI nothing is written and nothing is queued; the agent is told to ask brook in its reply.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { guardToolCall, protectedRoots } from "../../plugins/foryou/memory-guard.ts";

const fixture = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-ask-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
	writeFileSync(join(d, "inbox.jsonl"), "");
	return d;
};
const tools = d => {
	const t = {};
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {}, getActiveTools: () => [], setActiveTools() {}, on() {}, getSessionName: () => "4u", events: { on() { return () => {}; }, emit() {} } };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	return (name, p, ctx) => t[name].execute("x", p, undefined, undefined, ctx).then(r => r.content[0].text);
};
const plain = { fg: (_c, t) => t, bold: t => t };
/** brook 11-11: memory asks are the normal question component; this answers it by label and records what it drew. */
const questionUi = (answer, asked) => ({ mode: "tui", hasUI: true, ui: { custom: f => new Promise(res => { const c = f({ requestRender() {} }, plain, {}, res); asked.push(c.render(100).join("\n")); res(answer ? { answer, wasCustom: false } : null); }) } });
const ui = answer => { const shown = [], asked = []; const ctx = questionUi(answer, shown); const custom = ctx.ui.custom; ctx.ui.custom = f => custom(f).finally(() => asked.push({ title: shown.at(-1), options: [...shown.at(-1).matchAll(/\d\. (Save|Don't save|Something else)/g)].map(m => m[1]) })); return { asked, ctx }; };

test("remember asks at once with the target and exact lines; Save writes and logs", async () => {
	const d = fixture(), run = tools(d), { asked, ctx } = ui("Save");
	const out = await run("foryou", { action: "remember", target: "4u", add: ["No long dashes in drafts"], remove: ["be brief"] }, ctx);
	assert.equal(asked.length, 1);
	assert.deepEqual(asked[0].options, ["Save", "Don't save", "Something else"]);
	assert.match(asked[0].title, /4u/); assert.match(asked[0].title, /\+ .*No long dashes in drafts/); assert.match(asked[0].title, /− .*be brief/);
	assert.match(out, /^Saved/);
	const f = readFileSync(join(d, "memory", "4u.md"), "utf8");
	assert.match(f, /No long dashes in drafts/); assert.doesNotMatch(f, /be brief/);
	assert.match(readFileSync(join(d, "memory.log"), "utf8"), / 4u \+ .*No long dashes/);
	assert.ok(!existsSync(join(d, "memory-proposals.jsonl")), "no proposal store");
});

test("remember: Don't save writes nothing; the result says so", async () => {
	const d = fixture(), run = tools(d), { ctx } = ui("Don't save");
	const out = await run("foryou", { action: "remember", target: "person", person: "Parker", add: ["leads evals"] }, ctx);
	assert.match(out, /^Not saved: brook chose Don't save/);
	assert.ok(!existsSync(join(d, "memory", "people.md")));
	assert.ok(!existsSync(join(d, "memory-proposals.jsonl")));
});

test("remember with no UI: nothing written or queued; tells the agent to ask brook in its reply", async () => {
	const d = fixture(), run = tools(d);
	for (const ctx of [{ hasUI: false, ui: { select: async () => "Save" } }, undefined]) {
		const out = await run("loops", { action: "remember", target: "brook", add: ["Likes tables"] }, ctx);
		assert.match(out, /Not saved[\s\S]*ask brook in your reply/i);
	}
	assert.doesNotMatch(readFileSync(join(d, "memory", "SKILL.md"), "utf8"), /tables/);
	assert.ok(!existsSync(join(d, "memory-proposals.jsonl")));
});

test("tool description and prompt no longer send memory to 4u for approval", () => {
	const idx = readFileSync(new URL("../../plugins/foryou/index.ts", import.meta.url), "utf8");
	const prompt = readFileSync(new URL("../../plugins/foryou/4u-prompt.md", import.meta.url), "utf8");
	assert.doesNotMatch(idx + prompt, /approves|approve in 4u|Save \/ Don't save\)\. Continue/);
	assert.match(idx, /remember: [^"]*asks brook now/);
	for (const f of ["memory-proposals.ts", "memory-proposal-rows.ts"]) assert.ok(!existsSync(new URL(`../../plugins/foryou/${f}`, import.meta.url)), `${f} removed`);
});

const guardSetup = () => {
	const home = mkdtempSync(join(tmpdir(), "pix-guard-ask-")), pro = join(home, ".pix/proactive"), hub = join(home, "workspace/hub");
	mkdirSync(join(pro, "memory"), { recursive: true }); mkdirSync(join(hub, "skills/about-me"), { recursive: true }); mkdirSync(join(home, ".pi/agent/skills"), { recursive: true });
	writeFileSync(join(hub, "AGENTS.md"), "# rules\nold\n");
	symlinkSync(join(hub, "AGENTS.md"), join(home, ".pi/agent/AGENTS.md"));
	return { home, pro, hub, o: ctx => ({ dir: pro, cwd: home, by: "pix", roots: protectedRoots(home, pro), ctx }) };
};

test("guard: a protected edit asks with the diff; Save lets it run, Don't save and no UI block without queuing", async () => {
	const s = guardSetup(), edit = { toolName: "edit", input: { path: join(s.hub, "AGENTS.md"), edits: [{ oldText: "old", newText: "Rest from 20:00" }] } };
	const yes = ui("Save");
	assert.equal(await guardToolCall(edit, s.o(yes.ctx)), undefined, "Save: the edit goes through");
	assert.match(yes.asked[0].title, /AGENTS[\s\S]*− old\n\s*\+ Rest from 20:00/);
	const no = await guardToolCall(edit, s.o(ui("Don't save").ctx));
	assert.equal(no.block, true); assert.match(no.reason, /Don't save/);
	const none = await guardToolCall(edit, s.o({ hasUI: false }));
	assert.equal(none.block, true); assert.match(none.reason, /ask brook in your reply/i);
	assert.equal(readFileSync(join(s.hub, "AGENTS.md"), "utf8"), "# rules\nold\n", "the guard itself never writes");
	assert.ok(!existsSync(join(s.pro, "memory-proposals.jsonl")));
});
