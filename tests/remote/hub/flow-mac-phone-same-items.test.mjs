// @area ui-phone @speed pr
// brook 11-14: "the filter in iPhone or iPad is not consistent with what is shown in Mac. This is a long-term problem in
// our extension. Please fix it." One session state; the Mac and the phone (iPhone, iPad, monitor) must show the same
// item set: plan, 4u strip, status row, worker lines, footer, and how much of each tool's output a collapsed row shows.
// A filter added on one side only fails here. Also (brook 11-14 "check every 30 seconds ... seems a bit like hard
// code"): a screen part change pushes through an event, not a poll.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";
import { screenRows, todoPart, statusPart, setScreenPart, onScreenChange } from "../../../plugins/core/screen-state.ts";
import "../../../plugins/foryou/phi-registrations.ts"; // 4u registers its row (brook 12-10 repo split)
import { stripPartLines } from "../../../plugins/foryou/for-you-list.ts";
import { renderTodoList } from "../../../plugins/todo/todo-list.ts";
import { shownRow, subagentLine } from "../../../plugins/core/subagent-line.ts";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { recordToolRenderers } from "../../../plugins/core/shown-renderers.ts";
import { remoteMessages } from "../../../plugins/remote/session/remote-state.ts";
import { createAllToolRenderers } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/tools/renderers/index.js";

initTheme();
const NOW = Date.now();
const foryou = { count: 2, folded: false, rows: [
	{ id: "a", kind: "ask", text: "Reply to Sam about the lease", who: "Sam", urgent: true },
	{ id: "b", kind: "loop", text: "Check the relay deploy", who: "" },
] };
const todo = todoPart([{ id: 1, text: "v5 whole plan to brook", status: "done" }, { id: 2, text: "news-infra: first-seen", status: "active" }, { id: 3, text: "Ship it", status: "pending" }]);
const status = statusPart("2 background jobs, next check 18:04", false);
const subagents = [shownRow({ agent: "worker", task: "Kestrel repo", running: true, startedAt: NOW - 64_000, model: "opus 5.5" }, NOW)];
const screen = screenRows({ foryou, todo, status, subagents });
const footer = { right: "claude-opus-5-5 low", metrics: "CH 73.1% 58.2%/220k" };
const many = n => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
const TOOLS = [["bash", { command: "ls" }, many(30)], ["grep", { pattern: "x" }, many(30)], ["find", { pattern: "*" }, many(30)], ["ls", { path: "." }, many(30)], ["read", { path: "a.txt" }, many(30)], ["write", { path: "b.txt", content: "x" }, "Wrote b.txt"], ["web_search", { query: "q" }, many(30)]];

/** Lines of output the Mac's own Pi renderer shows for a collapsed, successful result (no hint lines). */
function macLines(name, args, out) {
	const r = createAllToolRenderers()[name];
	const theme = { fg: (_c, t) => t, bold: t => t, bg: (_c, t) => t };
	const keep = name in createAllToolRenderers() ? null : 10;  // Pi's fallback renderer shows 10 for any other tool
	if (keep !== null) return out.split("\n").slice(0, keep);
	const comp = r.renderResult({ content: [{ type: "text", text: out }], details: {} }, { expanded: false, isPartial: false }, theme, { args, state: {}, isError: false, showImages: false, cwd: "/tmp", lastComponent: undefined, expanded: false });
	const text = (comp?.render?.(200) ?? []).join("\n");
	return text.replace(/\x1b\[[0-9;]*m/g, "").split("\n").map(l => l.trim()).filter(l => /^line \d+$/.test(l) || l === "Wrote b.txt");
}

test("tool output: the phone preview is the Mac renderer's own collapsed text", () => {
	for (const [name, args, out] of TOOLS) {
		if (createAllToolRenderers()[name]) recordToolRenderers(name, () => createAllToolRenderers()[name]);
		const [m] = remoteMessages([{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: "x", name, arguments: args }] }, { role: "toolResult", toolCallId: "x", content: [{ type: "text", text: out }] }]);
		const phone = m.tools[0].preview.split("\n").map(l => l.trim()).filter(l => /^line \d+$/.test(l) || l === "Wrote b.txt");
		assert.deepEqual(phone, macLines(name, args, out), `${name}: phone preview == Mac collapsed lines`);
	}
});

for (const [layout, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`same items on Mac and ${layout} ${viewport.width}: plan, 4u, status, workers, footer, tool output`, async t => {
		const token = "m".repeat(32), hub = await startRemoteHub({ token, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		const tools = TOOLS.map(([name, args, out], i) => { const [m] = remoteMessages([{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: `t${i}`, name, arguments: args }] }, { role: "toolResult", toolCallId: `t${i}`, content: [{ type: "text", text: out }] }]); return m.tools[0]; });
		const messages = [{ id: "u1", role: "user", text: "same items fixture" }, { id: "a1", role: "assistant", text: "ok", tools }];
		await fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, screen, footer, subagents, messages }) });
		const page = await (await browser.newContext({ viewport, hasTouch: layout !== "monitor" })).newPage();
		await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; });
		await page.goto(`${base}/#token=${token}`); await page.getByText("same items fixture").waitFor();
		await page.waitForTimeout(500);

		assert.deepEqual(await page.$$eval("#liveStrip .sr-t", els => els.map(e => e.textContent)), foryou.rows.map(r => r.text), "4u strip rows (brook 12-13: the Mac at rest shows one line; rows are the same part)");
		const active = renderTodoList(todo.items, 200).find(l => l.startsWith("> "));
		assert.equal(`> 2 ${await page.locator("#todoNow").textContent()}`, active, "plan line");
		assert.equal(await page.locator("#todoCount").textContent(), `${todo.done}/${todo.total}`, "plan count");
		assert.equal((await page.locator(status.kind === "jobs" ? "#inspJobNote" : "#phoneWaits .sr-t").textContent()).trim(), status.text, "status row (jobs: in the inspector, brook 11-26)");
		const workers = await page.$$eval("#helpers .sa-row", els => els.map(e => e.textContent.replace(/\s+/g, " ").trim()));
		assert.deepEqual(workers.map(w => w.split(" ")[1]) /* [0] is the Mac glyph (brook 11-17) */, subagents.map(r => subagentLine(r, Date.now()).split("  ")[0]), "worker lines");
		assert.equal(workers.length, subagents.length, "one worker line per Mac line");
		const foot = await page.evaluate(() => JSON.stringify(current?.footer || {}));
		assert.ok(foot.includes("220k") && foot.includes("claude-opus-5-5 low"), "footer");
		for (const [i, [name, args, out]] of TOOLS.entries()) {
			const shown = await page.$eval(`[data-tool="t${i}"]`, el => [...el.querySelectorAll("pre:not(.tool-in)")].map(p => p.textContent).join("\n").split("\n").map(l => l.trim()).filter(l => /^line \d+$/.test(l) || l === "Wrote b.txt").join("\n"));
			const want = macLines(name, args, out);
			assert.deepEqual(shown ? shown.split("\n") : [], want, `${name}: phone tool output == Mac collapsed output`);
		}
	});
}