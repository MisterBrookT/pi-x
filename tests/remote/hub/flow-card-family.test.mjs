// @area chat @speed pr
// brook 11-05: every card in a chat is one component: tool, session chat, watchdog note, 4u. Same left edge, width,
// radius and padding; only the tint differs. Older Macs send 4u / chat notes in the folded "quiet" form: still one card.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { startRemoteHub } from "../../../plugins/remote/hub/remote-hub.ts";
import { remoteMessages } from "../../../plugins/remote/session/remote-state.ts";
import "../../../plugins/foryou/message-kind.ts"; // 4u registers its message kind (brook 12-10 repo split)
import { format } from "../../../plugins/chat/index.ts";

const note = { thread: "8da280bf", from: "news-infra", to: "for-you", kind: "chat", hop: 1, at: 0, text: "v1.1.8 prep: PR #26 is merged." };
const raw = [
	{ role: "user", content: "status?", timestamp: 1 },
	{ role: "assistant", content: [{ type: "toolCall", id: "b1", name: "bash", arguments: { command: "ls" } }], timestamp: 2 },
	{ role: "toolResult", toolCallId: "b1", content: [{ type: "text", text: "a" }], timestamp: 3 },
	{ role: "custom", customType: "phi-chat", display: true, details: note, content: format(note), timestamp: 4 },
	{ role: "custom", customType: "phi-watchdog", display: true, content: "bash ran 10 min with no output.", timestamp: 5 },
	{ role: "custom", customType: "phi-foryou-note", display: true, content: "[4u: urgent, Feishu]\n\nBring brook's cards up to date.", timestamp: 6 },
];
// The old Mac form: a quiet <details> note (sent before the Mac reloads).
const legacy = { id: "old", role: "system", text: '[chat chat from session "for-you", thread 62de3c33]\n\nx111 stuck at 129k.\n\nReply with chat send to="for-you" thread="62de3c33" if you need to.', html: '<details class="loop-ctx quiet"><summary>Note from for-you</summary><pre>x</pre></details>' };

for (const [name, viewport] of [["iPhone", { width: 402, height: 874 }], ["iPad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]]) {
	test(`one card family on ${name}: same left edge, width, radius; distinct tints`, async (t) => {
		const tk = "f".repeat(32), hub = await startRemoteHub({ token: tk, port: 0 }), browser = await chromium.launch();
		t.after(async () => { await browser.close(); await hub.close(); });
		const base = `http://127.0.0.1:${hub.port}`;
		const messages = [...remoteMessages(raw), legacy, { id: "z", role: "assistant", text: "done" }];
		await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${tk}` }, body: JSON.stringify({ name: "for-you", named: true, cwd: "/tmp", busy: false, messages }) });
		const page = await browser.newPage({ viewport, hasTouch: name !== "monitor" });
		await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
		await page.goto(`${base}/#token=${tk}`);
		await page.locator(".msgcard.mc-foryou").first().waitFor();
		const sel = { tool: "details.tool.ok", chat: ".msgcard.mc-chat >> nth=0", note: ".msgcard.mc-note", foryou: ".msgcard.mc-foryou", legacy: ".msgcard.mc-chat >> nth=1" };
		const geo = {};
		for (const [k, s] of Object.entries(sel)) geo[k] = await page.locator(s).evaluate((e) => { const r = e.getBoundingClientRect(), c = getComputedStyle(e); return { x: Math.round(r.x), w: Math.round(r.width), radius: c.borderTopRightRadius, bg: c.backgroundColor }; });
		for (const k of Object.keys(sel)) {
			assert.equal(geo[k].x, geo.tool.x, `${k} shares the tool card's left edge`);
			assert.ok(Math.abs(geo[k].w - geo.tool.w) <= 1, `${k} is as wide as a tool card (${geo[k].w} vs ${geo.tool.w})`);
			assert.equal(geo[k].radius, geo.tool.radius, `${k} radius`);
		}
		assert.equal(new Set([geo.tool.bg, geo.chat.bg, geo.note.bg, geo.foryou.bg]).size, 4, "each kind has its own tint");
		assert.match(await page.locator(sel.legacy).innerText(), /^for-you\s+thread 62de3c33\s+x111 stuck at 129k\.$/, "old quiet notes become the same card, boilerplate hidden");
		assert.equal(await page.locator("details.loop-ctx.quiet").count(), 0);
		await page.screenshot({ path: `.shots/card-family-${name}.png` });
	});
}
