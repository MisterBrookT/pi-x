// brook 11-09: "ensure everything consistent, our ui test not covered this... test ensure it rly works".
// End to end: a real Pi session (scripted model) with the real remote, chat (/talk) and footer plugins, the real hub,
// the deployed relay page (https://rc.brooktang.fun; PIX_E2E_LOCAL=1 uses the hub's own page) in Chromium at iPad and iPhone size.
// Per viewport: /talk (idle and while Pi works) turns talk mode on in the bottom footer line on the page and in the Mac
// snapshot, never in the row above the input, never a '/talk' bubble or a 'Steering:' row; one sent message is one bubble,
// also after a reload; the 4u count equals the open loops (old 'later'/'waiting' lines count as open).
// Usage: node scripts/verify-e2e-talk.mjs   (exit 0 = passed). Screenshots: .private/var/runs/test-ui/e2e-talk-<ts>/
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tmp = mkdtempSync(join(tmpdir(), "pix-e2e-talk-"));
process.env.PIX_HOME = join(tmp, "home"); // talk state and knobs stay here, never ~/.pix
process.env.PIX_PROACTIVE_DIR = join(tmp, "proactive");
process.env.PIX_CHAT_OFF = "1";
mkdirSync(process.env.PIX_HOME, { recursive: true }); mkdirSync(process.env.PIX_PROACTIVE_DIR, { recursive: true });

// Open loops: two pending, one onit, and old parked lines ('later', 'waiting') that now read as open; one closed.
const at = i => new Date(Date.now() - (10 - i) * 3600_000).toISOString();
const loop = (id, status, i) => ({ id, status, at: at(i), title: `E2E loop ${id}`, why: "e2e", action: "check", refs: [], source: "E2E", sourceKey: `e2e:${id}`, howToRead: "" });
const loops = [loop("l1", "pending", 1), loop("l2", "pending", 2), loop("l3", "onit", 3), loop("l4", "later", 4), loop("l5", "waiting", 5), loop("l6", "done", 6)];
writeFileSync(join(process.env.PIX_PROACTIVE_DIR, "inbox.jsonl"), loops.map(l => JSON.stringify(l)).join("\n") + "\n");
const OPEN = loops.filter(l => l.status !== "done").length;

const { chromium } = await import("playwright");
const { default: registerRemote } = await import("../plugins/remote/index.ts");
const { default: registerChat } = await import("../plugins/chat/index.ts");
// The footer imports .js specifiers: load it through Pi's own extension loader, as the CLI does.
const footerPath = new URL("../plugins/footer/index.ts", import.meta.url).pathname;
const { registerHubPlugin } = await import("../plugins/core/hub-plugin.ts");
const { forYouHub, forYouRelayAllowed } = await import("../plugins/foryou/hub.ts");
const { forYouStrip } = await import("../plugins/foryou/for-you-list.ts");
const { readRemoteToken, startRemoteHub } = await import("../plugins/remote/hub/remote-hub.ts");
import { readRelayKey, startRemoteRelayAgent } from "../plugins/remote/relay/remote-relay-agent.ts";
import { flat } from "../tests/helpers/session-read.mjs";
const { readRelayOrigin } = await import("../plugins/remote/relay/remote-relay-agent.ts");
const { piSession, say } = await import("../tests/helpers/pi-session.mjs");

const local = process.env.PIX_E2E_LOCAL === "1";
const relayOrigin = local ? undefined : await readRelayOrigin();
if (!local && (!relayOrigin || new URL(relayOrigin).origin !== "https://rc.brooktang.fun")) throw Error("Expected the deployed https://rc.brooktang.fun relay origin");
const output = new URL(`../.private/var/runs/test-ui/e2e-talk-${Date.now()}/`, import.meta.url).pathname;
mkdirSync(output, { recursive: true });
const report = { origin: relayOrigin ?? "local hub page", output, checks: [], screenshots: [], browserErrors: [], status: "failed" };
const check = (name, ok, detail = "") => { report.checks.push(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); assert.ok(ok, `${name}${detail ? `: ${detail}` : ""}`); };

// A minimal node:test-like context for piSession.
const cleanups = [];
const t = { after: f => cleanups.push(f), signal: new AbortController().signal };
let release; const gate = () => new Promise(r => { release = r; });
let browser;
try {
	registerHubPlugin("foryou", forYouHub({ dir: process.env.PIX_PROACTIVE_DIR }), forYouRelayAllowed);
	const tokenPath = join(tmp, "token"), relayKeyPath = join(tmp, "key");
	// The session only connects; this script plays the pix-hub service (hub + relay agent).
	const hubToken = await readRemoteToken(tokenPath), hub = await startRemoteHub({ token: hubToken, port: 0 }), port = hub.port;
	if (relayOrigin && !local) { const agent = startRemoteRelayAgent({ origin: relayOrigin, secret: await readRelayKey(relayKeyPath), localBase: `http://127.0.0.1:${port}`, localToken: hubToken }); agent.ready.catch(() => {}); cleanups.push(() => agent.stop()); }
	cleanups.push(() => hub.close());
	const h = await piSession(t, async ({ context }) => {
		const last = context.messages.at(-1).content.map(p => p.text ?? "").join("");
		if (last.includes("work a while")) await gate();
		return say(`echo: ${last}`);
	}, { tools: [], extensions: [pi => registerRemote(pi, { port, tokenPath, relayKeyPath, ...(relayOrigin ? { relayUrl: relayOrigin } : {}) }), registerChat], extensionPath: footerPath });
	if (local) await h.session.prompt("/rc tailnet"); else await h.session.prompt("/rc");
	const id = h.session.sessionManager.getSessionId();
	const token = readFileSync(tokenPath, "utf8").trim();
	const base = `http://127.0.0.1:${port}`, auth = { authorization: `Bearer ${token}` };
	const snapshot = async () => (await fetch(`${base}/api/sessions/${id}?after=0&all=1`, { headers: auth })).json().then(flat);
	const until = async (what, f, ms = 15_000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { if ((v = await f())) return v; await new Promise(r => setTimeout(r, 150)); } throw Error(`timed out: ${what}`); };
	const userTexts = () => h.session.messages.filter(m => m.role === "user").map(m => typeof m.content === "string" ? m.content : m.content.map(p => p.text ?? "").join(""));
	const url = local ? `${base}/#token=${token}` : `${relayOrigin}/#key=${readFileSync(relayKeyPath, "utf8").trim()}`;
	browser = await chromium.launch({ headless: true, ...(process.env.PIX_TEST_BROWSER_PATH ? { executablePath: process.env.PIX_TEST_BROWSER_PATH } : {}) });
	let sent = 0;
	for (const [name, viewport] of [["ipad", { width: 1180, height: 820 }], ["iphone", { width: 390, height: 844 }]]) {
		const page = await browser.newPage({ viewport, hasTouch: true, isMobile: name === "iphone" });
		page.on("pageerror", e => report.browserErrors.push(`${name}: ${e.message}`));
		await page.addInitScript(sid => { localStorage.pixRemoteSession = sid; }, id);
		await page.goto(url, { timeout: 25_000 });
		await page.locator("#piFooter").waitFor({ state: "attached", timeout: 25_000 }); await page.locator("#input").waitFor({ timeout: 25_000 });
		await until(`${name}: session commands list /talk`, async () => (await snapshot()).commands?.some(c => c.name === "talk"));
		await page.waitForFunction(sid => typeof current !== "undefined" && current?.id === sid && (current.commands || []).some(c => c.name === "talk"), id, { timeout: 25_000 }); // the page has the session open
		const shot = async file => { await page.screenshot({ path: output + file }); report.screenshots.push(output + file); };
		const send = async text => { await page.fill("#input", text); await page.evaluate(() => document.getElementById("form").requestSubmit()); };
		const footer = () => page.locator("#piFooter").innerText(); // visible text only: on the iPhone it must really show
		const rowAbove = () => page.locator("#phoneWaits").innerText().catch(() => "");
		const bubbles = text => page.evaluate(t => [...document.querySelectorAll("#messages .msg.user")].filter(e => e.textContent.includes(t)).length, text);
		const steers = () => page.evaluate(() => [...document.querySelectorAll("#messages .msg, #steers .msg")].filter(e => /Steering:/.test(e.textContent)).length);
		const talkCheck = async (label, on) => {
			await until(`${name} ${label}: page footer ${on ? "shows" : "drops"} talk mode`, async () => /talk mode/.test(await footer()) === on);
			const s = await until(`${name} ${label}: Mac footer ${on ? "shows" : "drops"} talk mode`, async () => { const s = await snapshot(); return /talk mode/.test(s.footer?.talk ?? "") === on && s; });
			check(`${name} ${label}: talk mode in the bottom footer on page and Mac (${on ? "on" : "off"})`, true);
			check(`${name} ${label}: not in the row above the input (page)`, !/talk mode/.test(await rowAbove()), await rowAbove());
			check(`${name} ${label}: not in the Mac status row (screen)`, !JSON.stringify(s.screen ?? []).includes("talk mode"));
			await page.waitForTimeout(600); // an echo would have arrived by now
			check(`${name} ${label}: no '/talk' bubble on the page`, (await bubbles("/talk")) === 0, `${await bubbles("/talk")} bubble(s)`);
			check(`${name} ${label}: no 'Steering:' row`, (await steers()) === 0);
			check(`${name} ${label}: no '/talk' in the session transcript`, !userTexts().some(x => x.includes("/talk")) && !(s.messages ?? []).some(m => m.role === "user" && m.text.includes("/talk")));
		};

		// 1. /talk idle: on; /talk again: off.
		await send("/talk"); await talkCheck("idle /talk", true); await shot(`${name}-talk-on.png`);
		await send("/talk"); await talkCheck("idle /talk again", false);

		// 1b. /talk while Pi works: runs at once, never queued as a steer.
		await send("work a while"); sent++;
		await until(`${name}: Pi busy`, async () => (await snapshot()).busy);
		await send("/talk"); await talkCheck("busy /talk", true); await shot(`${name}-busy-talk-on.png`);
		release(); await until(`${name}: Pi idle`, async () => !(await snapshot()).busy);
		await send("/talk"); await talkCheck("after busy /talk again", false);

		// 2. One message, one bubble, also after a reload.
		const text = `hello e2e ${name}`;
		await send(text); sent++;
		await until(`${name}: echo of '${text}'`, async () => (await snapshot()).messages?.some(m => m.text === `echo: ${text}`));
		await page.locator("#messages").getByText(`echo: ${text}`).waitFor({ timeout: 15_000 });
		await page.waitForTimeout(500);
		check(`${name}: exactly 1 bubble for '${text}'`, (await bubbles(text)) === 1, `${await bubbles(text)}`);
		await shot(`${name}-one-bubble.png`);
		await page.reload(); await page.locator("#messages").getByText(`echo: ${text}`).waitFor({ timeout: 25_000 }); await page.waitForTimeout(500);
		check(`${name}: still exactly 1 bubble after reload`, (await bubbles(text)) === 1, `${await bubbles(text)}`);
		check(`${name}: transcript has '${text}' once`, userTexts().filter(x => x === text).length === 1);

		// 3. 4u count = open loops.
		const strip = forYouStrip(process.env.PIX_PROACTIVE_DIR);
		check(`${name}: Mac 4u strip count = open loops`, strip.count === OPEN, `${strip.count} vs ${OPEN}`);
		const n = await until(`${name}: page 4u count`, async () => Number(await page.locator("#forYouCount").textContent()) || 0);
		check(`${name}: page 4u count = open loops`, n === OPEN, `${n} vs ${OPEN}`);
		await shot(`${name}-foryou-count.png`);
		await page.close();
	}
	check("transcript: no command became a user message", userTexts().length === sent, JSON.stringify(userTexts()));
	assert.deepEqual(report.browserErrors, [], "no browser page errors");
	report.status = "passed";
} catch (error) {
	report.failure = error.message;
	process.exitCode = 1;
	console.error(error);
} finally {
	release?.();
	await browser?.close();
	for (const f of cleanups.reverse()) { try { await f(); } catch {} }
	writeFileSync(output + "report.json", JSON.stringify(report, null, 2) + "\n");
	for (const c of report.checks) console.log(c);
	for (const s of report.screenshots) console.log(`screenshot ${s}`);
	console.log(`e2e talk + one bubble ${report.status}${report.failure ? `: ${report.failure}` : ""}; report ${output}report.json`);
	setTimeout(() => process.exit(process.exitCode ?? 0), 200).unref();
}
