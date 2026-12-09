// @area 4u @speed commit
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-11: asks wait only while brook is online (a message in the last 30 min); these tests answer as him.
import { mkdtempSync as __mk } from "node:fs";
import { tmpdir as __tmp } from "node:os";
process.env.PHI_HOME = __mk(__tmp() + "/phi-online-");
(await import("../../plugins/core/ask-timeout.ts")).markBrookMessage(Date.now());
// brook, 2026-11-11 (via 4u): the foryou `remember` question shows only Save / Don't save. "work like a normal question":
// he can also type his own answer (discuss, edit, "this shouldn't be memory"). The typed answer goes back to the agent
// that proposed it, and nothing is written to memory.
// brook, 2026-11-11 (wider, with a screenshot): the remember prompt reuses the normal
// question UI (context lines, options, free-text "Something else") on the Mac and the phone. A typed answer goes back
// to the agent and the change is NOT applied.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { QUESTION_OPEN } from "../../plugins/core/question-events.ts";

const plain = { fg: (_c, t) => t, bold: t => t };
/** A Mac TUI that answers the question component: Save / Don't save by label, or typed text. Records what was drawn. */
const tui = answer => {
	const shown = [];
	const ctx = { mode: "tui", hasUI: true, ui: { select: async () => { throw new Error("no 2-option picker"); }, custom: f => new Promise(res => {
		const c = f({ requestRender() {} }, plain, {}, res);
		shown.push(c.render(100).join("\n"));
		if (answer.typed) res({ answer: answer.typed, wasCustom: true });
		else res({ answer: answer.pick, wasCustom: false, index: answer.pick === "Save" ? 1 : 2 });
	}) } };
	return { ctx, shown };
};
const bus = () => { const opened = []; return { opened, events: { on() { return () => {}; }, emit: (n, d) => { if (n === QUESTION_OPEN) opened.push(d); } } }; };

const fixture = () => {
	const d = mkdtempSync(join(tmpdir(), "fy-q-")); mkdirSync(join(d, "memory"));
	writeFileSync(join(d, "memory", "SKILL.md"), "---\nname: about-me\n---\n# brook\n- PhD student\n");
	writeFileSync(join(d, "memory", "4u.md"), "# How 4u works\n- be brief\n");
		return d;
};
const tools = d => {
	const t = {}, b = bus();
	const pi = { registerTool: x => { t[x.name] = x; }, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, sendUserMessage() {}, getActiveTools: () => [], setActiveTools() {}, on() {}, getSessionName: () => "news-infra", events: b.events };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, badge: () => {} });
	return { opened: b.opened, run: (p, ctx, id = "call-7") => t.foryou.execute(id, p, undefined, undefined, ctx).then(r => r.content[0].text) };
};

test("remember goes through the question component: Save writes; phone gets the same question with the lines", async () => {
	const d = fixture(), { run, opened } = tools(d), { ctx, shown } = tui({ pick: "Save" });
	const out = await run({ action: "remember", target: "4u", add: ["No long dashes"] }, ctx);
	assert.match(out, /^Saved/);
	assert.match(readFileSync(join(d, "memory", "4u.md"), "utf8"), /No long dashes/);
	assert.match(shown[0], /1\. Save[\s\S]*2\. Don't save[\s\S]*3\. Something else/, "Save, Don't save and a typed answer");
	assert.match(shown[0], /\+ .*No long dashes/);
	assert.equal(opened.length, 1);
	assert.deepEqual(opened[0].options.map(o => o.label), ["Save", "Don't save"]);
	assert.match(opened[0].context, /\+ .*No long dashes/);
});

test("remember: Don't save writes nothing", async () => {
	const d = fixture(), { run } = tools(d);
	const out = await run({ action: "remember", target: "4u", add: ["x fact"] }, tui({ pick: "Don't save" }).ctx);
	assert.match(out, /^Not saved: brook chose Don't save/);
	assert.doesNotMatch(readFileSync(join(d, "memory", "4u.md"), "utf8"), /x fact/);
});

test("remember: a typed reply writes nothing and reaches the proposing agent as 'brook on proposal <id>: <text>'", async () => {
	const d = fixture(), { run } = tools(d);
	const out = await run({ action: "remember", target: "4u", add: ["x fact"] }, tui({ typed: "this shouldn't be memory" }).ctx, "call-9");
	assert.match(out, /brook on proposal call-9: this shouldn't be memory/);
	assert.match(out, /Nothing was written/);
	assert.doesNotMatch(readFileSync(join(d, "memory", "4u.md"), "utf8"), /x fact/);
	assert.ok(!existsSync(join(d, "memory.log")));
});

