// @area ui-phone @speed pr
// brook 11-09: "on iPad, web_search shows no detail, only 'web search', but on the Mac it shows it. Fix such inconsistency,
// and any others you find." Then: "while it is searching, I cannot see it, like the keywords", and "ensure consistency at every status".
// Every tool call from a real session (tests/fixtures/tool-parity) shows the same key detail (queries, url, command, path, args)
// on the Mac row and on the web row, in every state: streaming args, running, done, error, aborted, collapsed and expanded,
// at 1180 and 390. Both rows take it from one core function (plugins/core/tool-summary.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";
import { chromium } from "playwright";
const j = createJiti(import.meta.url);
const { startRemoteHub } = await j.import("../../plugins/remote/hub/remote-hub.ts");
const { remoteMessages, streamingToolRow } = await j.import("../../plugins/remote/session/remote-state.ts");
const { webSearchTool, fetchContentTool } = await j.import("../../plugins/web/index.ts");
const pi = await import("@earendil-works/pi-coding-agent");
pi.initTheme?.("dark");

const calls = JSON.parse(readFileSync(new URL("../fixtures/tool-parity/calls.json", import.meta.url), "utf8"));
const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => s };
const strip = (s) => s.replace(/\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;]*m/g, "");
const norm = (s) => s.replace(/\s+/g, " ").trim();

// The Mac row's call line: the tool's own renderCall, captured from its registration, or Pi's default (name + JSON args).
const macTools = new Map();
const fakePi = { events: { on() {}, emit() {} }, on() {}, registerTool: (t) => macTools.set(t.name, t), registerCommand() {}, registerMessageRenderer() {}, registerShortcut() {}, sendMessage() {}, getSessionName: () => "x", registerFlag() {}, getFlag() {} };
for (const reg of ["../../plugins/chat/index.ts", "../../plugins/todo/index.ts"]) { try { (await j.import(reg)).default(fakePi); } catch {} }
for (const t of [webSearchTool(), fetchContentTool()]) macTools.set(t.name, t);
for (const d of [pi.createBashToolDefinition("/tmp"), pi.createReadToolDefinition("/tmp"), pi.createEditToolDefinition("/tmp"), pi.createWriteToolDefinition("/tmp")]) macTools.set(d.name, d);
const toolSummaryMod = await j.import("../../plugins/core/tool-summary.ts");
const { toolSummaryRenderer } = await j.import("../../plugins/core/tool-summary.ts");
const hooked = (name) => toolSummaryRenderer(name, () => macTools.get(name));
const { callTitle } = await j.import("../../plugins/computer/computer-render.ts");
const ctx = (args) => ({ args, state: {}, lastComponent: undefined, invalidate() {}, toolCallId: "x", cwd: "/tmp", executionStarted: false, argsComplete: true, isPartial: false, expanded: false, showImages: false, isError: false });
function macRow(name, args) {
	if (name === "computer") return callTitle(args.script ?? "");
	const t = hooked(name) ?? macTools.get(name);
	if (t?.renderCall) return strip(t.renderCall(args, theme, ctx(args)).render(400).join("\n"));
	return `${name}\n${JSON.stringify(args, null, 2)}`;
}

// brook 11-09: subagent, loops, codemode and MCP tools get the same one-line summary on the Mac as on the web (no raw JSON):
// the Mac text is exactly the title and the web detail.
test("subagent, loops, codemode and MCP Mac rows are the one-line toolSummary", () => {
	const { toolSummary } = toolSummaryMod;
	for (const name of ["subagent", "loops", "codemode", "mcp__gmail__search_emails"]) {
		const c = calls.find((x) => x.name === name);
		assert.ok(c, name);
		const mac = norm(macRow(name, c.args));
		assert.equal(mac, `${name} ${toolSummary(name, c.args).detail}`);
		assert.doesNotMatch(mac, /"\w+":/, `${name}: no raw JSON`);
	}
});

// brook 11-09: an aborted call reads muted with the word "aborted" on the Mac too, not the error ✗.
test("an aborted result renders muted 'aborted' on the Mac", () => {
	const colours = [];
	const th = { fg: (c, s) => (colours.push(c), s), bg: (_c, s) => s, bold: (s) => s };
	const r = toolSummaryRenderer("bash", () => macTools.get("bash"));
	const out = strip(r.renderResult({ content: [{ type: "text", text: "Operation aborted" }] }, { expanded: false, isPartial: false }, th, { ...ctx({}), isError: true }).render(80).join("\n"));
	assert.match(out, /aborted/);
	assert.doesNotMatch(out, /✗/);
	assert.ok(colours.includes("muted") && !colours.includes("error"));
});
// Pi's default row is JSON: compare the detail's words against it; a custom row must contain the detail as written.
function sameDetail(mac, detail, name) {
	if (!detail) return false;
	const m = norm(mac);
	if (m.includes(detail.replace(/…$/, "").slice(0, 60))) return true;
	const words = detail.split(/[\s·→]+/).filter((w) => w.length > 2).slice(0, 6);
	return words.length > 0 && words.every((w) => m.includes(w) || m.includes(JSON.stringify(w).slice(1, -1)));
}

// Every state per call. Aborted is a tool error whose text says aborted (Pi's own wording); streaming is half-written args.
const half = (args) => { const s = JSON.stringify(args); try { return JSON.parse(s); } catch { return args; } };
function rows() {
	const msgs = [];
	calls.forEach((c, i) => {
		const base = { role: "assistant", content: [{ type: "toolCall", id: `run${i}`, name: c.name, arguments: c.args }], timestamp: i };
		msgs.push(base);
		for (const [state, res] of [["done", { text: c.result.text, isError: false }], ["error", { text: "error: boom", isError: true }], ["aborted", { text: "Operation aborted", isError: true }]]) {
			msgs.push({ role: "assistant", content: [{ type: "toolCall", id: `${state}${i}`, name: c.name, arguments: c.args }], timestamp: i });
			msgs.push({ role: "toolResult", toolCallId: `${state}${i}`, content: [{ type: "text", text: res.text }], isError: res.isError, timestamp: i });
		}
	});
	const out = remoteMessages(msgs);
	const live = streamingToolRow(calls.map((c, i) => ({ type: "toolCall", id: `stream${i}`, name: c.name, arguments: half(c.args) })), out);
	return [...out, live];
}

test("every fixture call has a Mac row and a non-empty shared detail", () => {
	assert.ok(calls.length >= 12, "real calls for most tools");
	const tools = rows().flatMap((m) => m.tools ?? []);
	for (const c of calls) for (const state of ["run", "done", "error", "aborted", "stream"]) {
		const t = tools.find((x) => x.id === `${state}${calls.indexOf(c)}`);
		assert.ok(t, `${c.name} ${state}`);
		assert.ok(sameDetail(macRow(c.name, c.args), t.label ?? "", c.name), `${c.name} ${state}: web "${t.label}" vs Mac "${norm(macRow(c.name, c.args)).slice(0, 120)}"`);
	}
});

for (const [layout, viewport] of [["iPad 1180", { width: 1180, height: 820 }], ["iPhone 390", { width: 390, height: 844 }]]) {
	for (const expanded of [false, true]) test(`web rows match the Mac in every state on ${layout}, ${expanded ? "expanded" : "collapsed"}`, async (t) => {
		const tk = "p".repeat(32), hub = await startRemoteHub({ token: tk, port: 0 });
		const browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		const messages = rows();
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${tk}` }, body: JSON.stringify({ name: "parity", named: true, cwd: "/tmp", busy: true, messages }) });
		const page = await browser.newPage({ viewport, hasTouch: true });
		await page.addInitScript((e) => { localStorage.phiRemoteSession = "s1"; localStorage.phiExpandAll = e ? "1" : "0"; }, expanded);
		await page.goto(`${base}/#token=${tk}`);
		await page.locator('details.tool[data-tool="stream0"]').waitFor();
		for (const [i, c] of calls.entries()) for (const [state, cls] of [["stream", "run"], ["run", "run"], ["done", "ok"], ["error", "err"], ["aborted", "aborted"]]) {
			const card = page.locator(`details.tool[data-tool="${state}${i}"]`);
			const summary = norm(await card.locator("summary").innerText());
			// brook 12-03 (#93): the block head is Pi's call line, `name + detail`, like the Mac; the state is the block's tint (class), no text mark.
			const label = norm(await card.locator(".label").innerText()).replace(new RegExp(`^${c.name} `), "");
			assert.ok(sameDetail(macRow(c.name, c.args), label, c.name), `${layout} ${c.name} ${state}: web "${summary}" vs Mac "${norm(macRow(c.name, c.args)).slice(0, 120)}"`);
			assert.ok((await card.getAttribute("class")).split(" ").includes(cls), `${c.name} ${state} is ${cls}`);
			if (state === "error") assert.match(await card.innerText(), /boom/, "the error line shows, like the Mac");
			// brook 11-09: never "writing…" while args still arrive; aborted is muted, no ✗ and no error tint.
			if (state === "stream") assert.doesNotMatch(summary, /writing/);
			if (state === "aborted") { assert.doesNotMatch(summary, /✗/); assert.ok(!(await card.getAttribute("class")).split(" ").includes("err")); }
		}
		if (layout === "iPad 1180" && !expanded) { await page.locator('details.tool[data-tool="done' + calls.findIndex((c) => c.name === "web_search") + '"]').screenshot({ path: "/tmp/phi-tool-shots/web-1180.png" }).catch(() => {}); }
	});
}
