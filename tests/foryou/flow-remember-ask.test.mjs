// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-11: asks wait only while brook is online (a message in the last 30 min); these tests answer as him.
import { mkdtempSync as __mk } from "node:fs";
import { tmpdir as __tmp } from "node:os";
process.env.PHI_HOME = __mk(__tmp() + "/phi-online-");
(await import("../../plugins/core/ask-timeout.ts")).markBrookMessage(Date.now());
// brook, 2026-11-11: "change the 4u memory adding approach, not in 4u, instead, they should just as a normal question.
// you know. so that i can decide instantly. this make whole thing more simple."
// remember ask brook right away in the calling session: Save writes, Don't save writes nothing.
// With no UI nothing is written and nothing is queued; the agent is told to ask brook in its reply.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";

const fixture = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-ask-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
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
	const out = await run("foryou", { action: "remember", target: "brook", add: ["leads evals"] }, ctx);
	assert.match(out, /^Not saved: brook chose Don't save/);
	assert.doesNotMatch(readFileSync(join(d, "memory", "SKILL.md"), "utf8"), /leads evals/);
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
	assert.match(idx, /remember: [^"]*ask brook now/);
	for (const f of ["memory-proposals.ts", "memory-proposal-rows.ts"]) assert.ok(!existsSync(new URL(`../../plugins/foryou/${f}`, import.meta.url)), `${f} removed`);
});

// brook, 2026-11-20 (via 4u): "remove the memory-guard question entirely". No tool_call/tool_result hook asks about
// edits to the hub or memory files; agents write them like any file. No replacement gate, no flag.
test("no memory guard: the guard file is gone and foryou registers no tool_call / tool_result hook", () => {
	assert.ok(!existsSync(new URL("../../plugins/foryou/memory-guard.ts", import.meta.url)));
	const hooks = [];
	register({ on: (ev) => hooks.push(ev), registerTool() {}, registerCommand() {}, registerShortcut() {}, registerMessageRenderer() {}, events: { on: () => () => {}, emit() {} }, getSessionName: () => "x" }, { dir: mkdtempSync(join(tmpdir(), "fy-noguard-")) });
	assert.ok(!hooks.includes("tool_call") && !hooks.includes("tool_result"), hooks.join(","));
});
