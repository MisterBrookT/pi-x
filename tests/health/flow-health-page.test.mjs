// @area health @speed pr
// brook 2026-12-19: "Phone page: the same views in the health plugin's web piece ... It reads a hub route the health plugin
// serves (relayed for the phone). Desktop and phone layouts; tables scroll sideways on the phone ... a browser check of the
// phone view at 402 and 1920."
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "pg-"));
process.env.PHI_HOME = dir;
process.env.STATE_EVENTS = join(dir, "events");
const { startTerminalHub } = await import("../helpers/terminal-page.mjs");
const { healthHub } = await import("../../plugins/health/hub.ts"), { view } = await import("../../plugins/health/home.ts");

const NOW = Date.parse("2026-12-19T12:00:00Z"), H = 3600_000, iso = t => new Date(t).toISOString();
const run = (h, c, b = "main") => ({ workflowName: "ci", headBranch: b, event: "push", status: "completed", conclusion: c, createdAt: iso(NOW - h * H), startedAt: iso(NOW - h * H), updatedAt: iso(NOW - h * H + 240_000) });
const data = { runs: [run(1, "failure"), run(5, "success")], prs: [], commits: [] };
const repos = Object.fromEntries(["phi", "pi-x", "agent-config", "mactools", "kestrel", "mlinfra", "studio", "docapp", "finbench"].map(n => [n, data]));
const repoList = Object.keys(repos).map(name => ({ name, slug: `o/${name}` })); // config knobs.dev.repos
const src = () => ({ repos: () => repoList, dev: () => ({ at: NOW - 4 * 60_000, repos }), mac: () => ({ load: [3, 2, 1], pressure: 1, swapUsed: 0, swapTotal: 0, ps: [], owners: [] }), agents: () => ["Agent time"], sessions: () => [], cores: 8 });

const token = "h".repeat(32), browser = useBrowser();
let hub, base;
test.before(async () => { hub = await startTerminalHub({ token, port: 0, transports: [], termSocket: join(dir, "term.sock"), plugins: [healthHub(args => view(args, src(), NOW))] }); base = `http://127.0.0.1:${hub.port}`; });
test.after(async () => { await fetch(`${base}/api/term/quit`, { method: "POST", headers: { authorization: `Bearer ${token}` } }).catch(() => {}); await hub.close(); });

for (const [label, viewport] of [["iPhone 402", { width: 402, height: 874 }], ["monitor 1920", { width: 1920, height: 1080 }]]) {
	test(`${label}: + menu > Health opens the summary; Dev shows the repo table (scrolling sideways on the phone); a repo opens its detail`, async (t) => {
		const page = await newPage(t, { viewport, hasTouch: true }), errors = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}/v2/#token=${token}`);
		await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 20000 });
		await page.evaluate(() => { document.body.classList.add("show-side"); document.getElementById("side-new").click(); });
		await page.locator('.menu button[data-item="Health"]').click();
		await page.evaluate(() => document.body.classList.remove("show-side"));
		const box = page.locator(".term.on .hl");
		await box.locator("h3", { hasText: "Health" }).waitFor();
		assert.match(await box.innerText(), /✗ dev: phi main red/);
		await box.locator('.hl-nav button[data-v="dev"]').first().click();
		await box.locator("h3", { hasText: "Dev (cache 4.0m ago" }).waitFor();
		assert.equal(await box.locator("table tr").count(), 10, "a header and nine repos");
		const fit = await box.locator(".hl-scroll").first().evaluate(e => ({ sw: e.scrollWidth, cw: e.clientWidth, page: document.documentElement.scrollWidth, vw: innerWidth }));
		assert.ok(fit.page <= fit.vw, "the page itself never scrolls sideways");
		if (viewport.width < 700) assert.ok(fit.sw > fit.cw, "on the phone the table scrolls inside its box");
		else assert.ok(fit.sw <= fit.cw, "on the monitor the table fits");
		const shots = process.env.HEALTH_SHOTS;
		if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({ path: join(shots, `page-dev-${viewport.width}.png`) }); }
		await box.locator('a[data-v="kestrel"]').click();
		await box.locator("h3", { hasText: "kestrel (o/kestrel)" }).waitFor();
		assert.match(await box.innerText(), /CI runs/);
		assert.deepEqual(errors, []);
	});
}
