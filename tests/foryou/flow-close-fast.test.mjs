// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-09: "on iPad, in the 4u list, closing something with × is not very responsive, slow."
// Through the relay (phone <-> relay <-> Mac hub), tapping × on a 4u strip row removes the row at once (within 100 ms),
// before the Mac answers. Later snapshots that still carry the row do not bring it back while the close is pending or
// after it is confirmed. If the Mac refuses (500), the row comes back with a short note.
import { openInspector } from "../helpers/inspector.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { WebSocketServer } from "ws";
import { chromium } from "playwright";
const { remoteAppHtml } = await import("../../plugins/remote/web/build.ts");
const { remoteRelayWebScript } = await import("../../plugins/remote/web/remote-relay-web.ts");
const { startRemoteRelayAgent } = await import("../../plugins/remote/transports/cloudflare/relay-agent.ts");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { forYouHub, forYouRelayAllowed } = await import("../../plugins/foryou/hub.ts");
const { registerHubPlugin } = await import("../../plugins/shared/hub-plugin.ts");
const { addItem } = await import("../../plugins/foryou/items.ts");

/* A phone on cellular/Wi-Fi to the Worker and on to the Mac: each relay hop waits LAG ms. */
const LAG = 150;
async function rig(t, { fail = false } = {}) {
	const d = mkdtempSync(join(tmpdir(), "fy-fc-")); mkdirSync(join(d, "memory")); 	const items = ["Oak Yang shares an image", "Chen Kai: timesheet", "WISE talk slides"].map(title => addItem({ text: title, source: "Feishu: K", sourceKey: "feishu:k" }, d, undefined, { kind: "direct-prompt" }));
	const page = remoteAppHtml.replace("<script>", `<script>\n${remoteRelayWebScript}\n`);
	const srv = createServer((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(page); });
	const rooms = new Map(), wss = new WebSocketServer({ noServer: true });
	srv.on("upgrade", (req, sock, head) => {
		const m = req.url.match(/^\/socket\/([a-f0-9]{64})\/(agent|phone)$/); if (!m) return sock.destroy();
		wss.handleUpgrade(req, sock, head, ws => {
			const r = rooms.get(m[1]) ?? { agent: new Set(), phone: new Set() }; rooms.set(m[1], r); r[m[2]].add(ws);
			ws.on("message", x => { if (String(x) === "ping") return ws.send("pong"); const s = String(x); setTimeout(() => { for (const p of r[m[2] === "phone" ? "agent" : "phone"]) p.send(s); }, LAG); });
			ws.on("close", () => r[m[2]].delete(ws));
		});
	});
	await new Promise(r => srv.listen(0, "127.0.0.1", r));
	const fy = forYouHub({ dir: d });
	const plugin = fail ? ctx => { const p = fy(ctx); return { ...p, route: (m, path, b) => /\/dismiss$/.test(path) ? { status: 500, body: { error: "Mac said no" } } : p.route(m, path, b) }; } : fy;
	registerHubPlugin("foryou", plugin, forYouRelayAllowed);
	const origin = `http://127.0.0.1:${srv.address().port}`, token = "f".repeat(32), secret = randomBytes(32).toString("base64url");
	const hub = await startRemoteHub({ token, port: 0, home: d, plugins: [plugin] });
	const base = `http://127.0.0.1:${hub.port}`;
	const put = () => fetch(`${base}/agent/phi-foryou`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", cwd: "/tmp", busy: false, messages: [{ id: "1-1", role: "assistant", text: "hello strip" }] }) });
	await put();
	const agent = startRemoteRelayAgent({ origin: origin + "/", secret, localBase: base, localToken: token });
	await agent.ready;
	t.after(async () => { agent.stop(); await hub.close(); wss.close(); srv.close(); });
	return { origin, secret, items, put };
}

async function openStrip(t, r, width) {
	const browser = await chromium.launch(); t.after(() => browser.close());
	const page = await (await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true })).newPage();
	await page.addInitScript(() => { localStorage.phiWs = JSON.stringify({ insp: true }); /* brook 11-26: these rows live in the inspector now */ localStorage.phiRemoteSession = "phi-foryou"; localStorage.phiFyChat = "1"; localStorage.phiLiveFold = "0"; });
	await page.goto(`${r.origin}/#key=${r.secret}`); await openInspector(page);
	await page.waitForSelector(`#liveStrip [data-strip-card="${r.items[0].id}"]`, { timeout: 20000 });
	return page;
}
const tapX = (page, id) => page.evaluate(id => new Promise(res => {
	const sel = `#liveStrip [data-strip-card="${id}"]`, t0 = performance.now();
	document.querySelector(sel + " [data-x]").click();
	const tick = () => document.querySelector(sel) ? (performance.now() - t0 > 10000 ? res(-1) : requestAnimationFrame(tick)) : res(performance.now() - t0);
	tick();
}), id);

for (const width of [1180, 390]) {
	test(`4u strip x (${width}px, relay): the row leaves within 100 ms and stays gone`, async t => {
		const r = await rig(t), page = await openStrip(t, r, width);
		const ms = await tapX(page, r.items[0].id);
		console.log(`# ${width}px tap x -> row gone: ${ms.toFixed(1)} ms`);
		assert.ok(ms >= 0 && ms < 100, `row gone in ${ms} ms`);
		await r.put(); await page.waitForTimeout(1500);
		assert.equal(await page.locator(`#liveStrip [data-strip-card="${r.items[0].id}"]`).count(), 0, "not back after the next snapshots");
		assert.equal(await page.locator(`#liveStrip [data-strip-card="${r.items[1].id}"]`).count(), 1, "the other rows stay");
	});
	test(`4u strip x (${width}px, relay): a Mac failure brings the row back with a short note`, async t => {
		const r = await rig(t, { fail: true }), page = await openStrip(t, r, width);
		const ms = await tapX(page, r.items[0].id);
		assert.ok(ms >= 0 && ms < 100, `row gone in ${ms} ms`);
		await page.waitForSelector(`#liveStrip [data-strip-card="${r.items[0].id}"]`, { timeout: 10000 });
		assert.match(await page.locator("#composerStatus").textContent(), /Could not close|Mac said no/);
	});
}
