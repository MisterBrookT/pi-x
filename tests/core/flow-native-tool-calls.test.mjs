// @area tools @speed pr
// brook 11-17: "for text style. you know our phi's tool calling block like subagent launch, should be same with native
// pi's style like tool calling. that makes everything easy? dont change it [Pi's native]. you can analysis how pi's
// native wording design. that is clear". Every phi tool's call line is Pi's shape: the tool name in bold toolTitle,
// then the key argument plainly; no bracket tags, no prose like "Asking you"; results carry no "ok —" banners.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
const j = createJiti(import.meta.url);
const { toolSummaryRenderer } = await j.import("../../plugins/core/tool-summary.ts");
const { webSearchTool, fetchContentTool } = await j.import("../../plugins/web/index.ts");
const { resultLines } = await j.import("../../plugins/computer/computer-render.ts");

const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => `<b>${s}</b>` };
const tools = new Map();
const fakePi = { events: { on() { return () => {}; }, emit() {} }, on() {}, registerTool: (t) => tools.set(t.name, t), registerCommand() {}, registerMessageRenderer() {}, registerShortcut() {}, sendMessage() {}, getSessionName: () => "x", registerFlag() {}, getFlag() {}, getActiveTools: () => [], setActiveTools() {} };
for (const reg of ["../../plugins/chat/index.ts", "../../plugins/todo/index.ts", "../../plugins/question/index.ts", "../../plugins/computer/index.ts"]) { try { (await j.import(reg)).default(fakePi); } catch {} }
for (const t of [webSearchTool(), fetchContentTool()]) tools.set(t.name, t);

const ctx = { state: {}, invalidate() {}, isError: false, expanded: false, argsComplete: true, isPartial: false };
const callLine = (name, args) => {
	const t = toolSummaryRenderer(name, () => tools.get(name)) ?? tools.get(name);
	return t.renderCall(args, theme, { ...ctx, args }).render(400).join("\n").split("\n")[0].trimEnd();
};

const CASES = {
	subagent: [{ action: "start", tasks: [{ agent: "worker", task: "fix the footer" }] }, "subagent start worker fix the footer"],
	chat: [{ action: "send", to: "bench", message: "hi" }, "chat send bench"],
	update_plan: [{ explanation: "tests pass", plan: [] }, "update_plan tests pass"],
	question: [{ question: "Ship now?", options: [] }, "question Ship now?"],
	computer: [{ script: "await cua.look({app:'Finder'})" }, "computer look"],
	web_search: [{ queries: ["pi tui"] }, "web_search pi tui"],
	fetch_content: [{ url: "https://x.dev" }, "fetch_content https://x.dev"],
	codemode: [{ code: "return 1" }, "codemode return 1"],
};

for (const [name, [args, want]] of Object.entries(CASES)) test(`${name}: call line is bold name + key argument`, () => {
	const line = callLine(name, args);
	assert.match(line, new RegExp(`^<b>${name}</b>( |$)`), line);
	assert.doesNotMatch(line, /\[[a-z]+\]|·|Asking you/);
	assert.equal(line.replace(/<\/?b>/g, ""), want);
});

test("computer result has no 'computer ok —' banner", () => {
	const { title } = resultLines("Result: 1", { actions: 1, events: [{ kind: "call" }] }, false);
	assert.doesNotMatch(title, /computer|—/);
});
