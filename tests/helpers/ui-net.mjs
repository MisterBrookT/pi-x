// Safety net for the phone page split (brook 11-10: "can we add tests. so that migrating guarantee, ui behavior not changed?").
// Serves the built page with a frozen fake state (tests/fixtures/ui-baseline/state.json), a fixed clock and no animations,
// so the same build always paints the same pixels. Used by tests/ui-net-*.test.mjs.
// brook 2026-12-16 (pixels red on a bare run since #56): these files are @real, so the hermetic preload does not run, and
// #56 dropped the "under node --test an unset PHI_PACKAGES = base alone" default; the page then loaded this Mac's personal
// packages. The baselines are the base alone, so the page here always is.
process.env.PHI_PACKAGES ??= "";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

export const FIX = new URL("../fixtures/ui-baseline/", import.meta.url);
export const STATE = JSON.parse(readFileSync(new URL("state.json", FIX), "utf8"));
export const VIEWPORTS = { iphone: { width: 390, height: 844, mobile: true }, ipad: { width: 1180, height: 820, mobile: true }, mac: { width: 1440, height: 900, mobile: false } };

/** A tiny hub stand-in: GET / is the page, /api/events is an open SSE stream, /api/* answers from the fixture. */
export async function startFakeHub(html) {
	const state = structuredClone(STATE), calls = [], streams = new Set();
	const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
	const srv = createServer(async (req, res) => {
		const url = new URL(req.url, "http://x"), p = url.pathname;
		let body = ""; for await (const c of req) body += c;
		if (p === "/sw.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(""); }
		if (p.startsWith("/api/")) calls.push({ method: req.method, path: p, body });
		if (p === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(html); }
		if (p === "/api/events") {
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
			res.write(`event: sessions\ndata: ${JSON.stringify(state.sessions)}\n\n`);
			res.write(`event: foryou\ndata: ${JSON.stringify(state.foryou)}\n\n`);
			streams.add(res); req.on("close", () => streams.delete(res)); return;
		}
		if (hub.extra?.[p]) return json(res, 200, await hub.extra[p](url.searchParams));
		const s = p.match(/^\/api\/sessions\/([^/]+)(\/.*)?$/);
		if (s && req.method === "GET" && !s[2]) { const d = state.details[decodeURIComponent(s[1])]; if (!d) return json(res, 404, { error: "gone" }); const { messages = [], ...meta } = d; return json(res, 200, { cursor: 1, n: messages.length, reset: true, meta, changed: messages.map((m, i) => [i, m]) }); }
		if (s && req.method === "POST") return json(res, 202, { queued: true });
		if (p === "/api/foryou") return json(res, 200, state.foryou);
		if (req.method === "POST") return json(res, 200, { ok: true });
		const empty = { "/api/links": [], "/api/past": [], "/api/folders": { path: "/tmp", dirs: [] }, "/api/accounts": { accounts: [] }, "/api/web-map": { routes: [] }, "/api/mac": {}, "/api/behavior": {}, "/api/push": {}, "/api/here": { ok: true } };
		return json(res, 200, empty[p] ?? {});
	});
	await new Promise(r => srv.listen(0, "127.0.0.1", r));
	const send = (event, data) => { for (const r of streams) r.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
	const hub = { base: `http://127.0.0.1:${srv.address().port}`, calls, state, send, close: () => { for (const r of streams) r.destroy(); return new Promise(r => srv.close(r)); } };
	return hub;
}

/** One browser page on the fake hub, with the fixed clock, reduced motion, light scheme and console errors collected. */
export async function openPage(browser, hub, vp, { session = "work", storage = {} } = {}) {
	const v = VIEWPORTS[vp];
	const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 1, hasTouch: v.mobile, isMobile: false, reducedMotion: "reduce", colorScheme: "light", locale: "en-US", timezoneId: "Asia/Shanghai" });
	const page = await ctx.newPage(), errors = [];
	page.on("pageerror", e => errors.push("pageerror: " + e.message));
	page.on("console", m => { if (m.type() === "error") errors.push("console: " + m.text()); });
	await page.clock.setFixedTime(new Date(STATE.now));
	await page.addInitScript(({ session, storage }) => {
		// No animations: transitions  and keyframes are switched off before paint.
		document.addEventListener("DOMContentLoaded", () => { const st = document.createElement("style"); st.textContent = "*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}"; document.head.appendChild(st); });
		localStorage.phiRemoteSession = session;
		for (const [k, v] of Object.entries(storage)) localStorage[k] = v;
	}, { session, storage });
	await page.goto(`${hub.base}/#token=${"t".repeat(32)}`);
	await settle(page);
	return { page, errors, ctx };
}

/** Fonts loaded + two animation frames + running CSS transitions ended: layout is done. A time `ms` adds a fixed sleep (counted by flow-no-fixed-waits). */
export async function settle(page, ms = 0) {
	if (ms) await page.waitForTimeout(ms);
	await page.evaluate(() => document.fonts.ready);
	await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
	// 12-09: the real condition after a tap or key that slides a panel: every finite CSS transition/animation has ended.
	await page.waitForFunction(() => document.getAnimations().every(a => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity), null, { timeout: 3000 }).catch(() => {});
}

/** The key views of the base page (brook 12-11: the 4u timeline is phi-personal's, not the base's). Each sets up one screen from a fresh page; storage is applied before the page script runs. */
export const VIEWS = {
	list: { session: "work", go: async (page, vp) => { if (vp === "iphone") { await page.evaluate(() => setDrawer(true)); await page.evaluate(() => new Promise(r => setTimeout(r, 150))); await page.evaluate(() => document.activeElement?.blur()); /* brook 11-17: no top bar, no #menu; blur = as after a tap. 12-20 (nightly): setDrawer focuses the row in a 60 ms timer; waiting on the page's own clock means that timer has run before the blur (a Node-side wait raced it under load and left the focus ring in 1 of 3 runs) */ } } },
	chat: { session: "work" },
	doodle: { session: "empty" },
	strip: { session: "phi-foryou", storage: { phiLiveFold: "0" } },
	question: { session: "ask" },
	composer: { session: "work", go: async page => { await page.click("#input"); await page.keyboard.type("Draft with the keyboard /"); } },
};

export const shot = page => page.screenshot({ animations: "disabled", caret: "hide", scale: "css" });

/** Count differing pixels between two PNG buffers, decoded in the browser (no image deps). */
export async function pixelDiff(page, a, b) {
	return page.evaluate(async ([a, b]) => {
		const load = async s => { const i = new Image(); i.src = "data:image/png;base64," + s; await i.decode(); const c = new OffscreenCanvas(i.width, i.height), x = c.getContext("2d"); x.drawImage(i, 0, 0); return x.getImageData(0, 0, i.width, i.height); };
		const [x, y] = [await load(a), await load(b)];
		if (x.width !== y.width || x.height !== y.height) return { size: true, n: -1 };
		let n = 0; for (let i = 0; i < x.data.length; i += 4) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) n++;
		return { n };
	}, [a.toString("base64"), b.toString("base64")]);
}

// brook 2026-11-20 (pixel flake, iphone composer 22-25 px under full-suite load): Chromium's partial raster redrew only
// the typed-in tiles, then a later full re-raster shifted the rounded box corner's antialiasing by 1-2 levels, so the
// shot depended on timing. Every tile is rastered whole, so a view paints the same at any moment.
export const launch = () => chromium.launch({ args: ["--disable-partial-raster"] });
