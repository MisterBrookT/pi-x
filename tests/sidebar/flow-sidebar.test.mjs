// @area ui-phone @speed pr
// @passes-on-base the parent write is POST now (phi #306: the relay forwards a body only with POST); the rule is unchanged
// brook 2026-12-13 (docs/agents.md "Two tiers, the board, the sidebar"): "phi-personal's sidebar.config shows group ->
// sessions -> running subagents, with the run state on the row (phi  build: review 2/3). Finished subagents leave the
// sidebar ... Drag a session onto a group in the sidebar to set its parent."
// brook 2026-12-14 (screenshot: "ml / ml", "learn / learn", "life / life"; todo counts "so ugly"): "A meta session is its
// group, drawn once: the group header IS the meta session's row (click opens it, its busy spinner and needs-you show on it);
// its sessions indent under it; a meta with no sessions is one row. Label = the session name. Sessions with no group go
// below all groups." Remove the todo from the sidebar rows.
// Rule: with this package installed, both pages at iPhone 402, iPad 1180 and monitor 1920 draw no header row: the meta
// session's row leads (its name once, its spinner on it), its sessions at depth 1, a running subagent under its session, a
// finished one gone, the run state on the row and no todo, a meta with no sessions one row, no-group sessions last; dragging
// a session row onto the meta session's row makes it the parent (the hub keeps it). Shots: ~/.phi/shots/board-*.png when PHI_SHOTS=1.
import "../helpers/hermetic.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { newPage, useBrowser } from "../helpers/browser.mjs";

const dir = mkdtempSync(join(tmpdir(), "phi-sidebar-")), runsDir = join(dir, "runs");
process.env.STATE_EVENTS = join(dir, "events");
mkdirSync(runsDir);
const { emit } = await import("../../state/index.ts");
const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
const { groupsHub } = await import("../../plugins/remote/hub/groups.ts");
const todos = [{ text: "a", status: "done" }, { text: "b", status: "active" }, { text: "c", status: "pending" }];
const SESSIONS = [["S-orch", "tools", "/w/tools", { role: "meta" }], ["S-phi", "phi", "/w/tools/phi", { parent: "S-orch", todos }], ["S-life", "life", "/w/brook", { role: "meta" }],
	["S-w", "worker-1", "/w/tools/phi", { parent: "S-phi", role: "worker", run: "R1:review:t" }], ["S-old", "worker-0", "/w/tools/phi", { parent: "S-phi", role: "worker", run: "R0:work:t" }],
	["S-hub", "hub", "/w/hub", {}]];
// Their pid is an orphaned sleep: run from a tmux pane, the page would attach to that pane (base flow-term.test.mjs, 12-12).
const outside = Number(execFileSync("sh", ["-c", "sleep 600 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim());
process.on("exit", () => { try { process.kill(outside); } catch {} });
for (const [id, name, cwd, x] of SESSIONS) emit("session", id, "started", { fields: { pid: outside, cwd, name, ...(x.parent ? { parent: x.parent } : {}) } });
emit("session", "S-orch", "busy", {}); // the new page reads busy from the state log, the old page from the snapshot
const build = { start: "work", states: { work: { agent: "worker", next: "review" }, review: { agent: "reviewer", choose: [{ if: "ok", go: "done" }, { else: "work", maxRounds: 3 }] }, done: { end: "done" } } };
const now = Date.now(), log = (id, extra) => writeFileSync(join(runsDir, `${id}.jsonl`), [{ type: "started", id, name: "build", workflow: build, goal: "g", time: now, session: "S-phi" }, { type: "entered", state: "work", time: now }, ...extra].map(e => JSON.stringify(e)).join("\n"));
log("R1", [{ type: "entered", state: "review", edge: "review->work", time: now }, { type: "slot_started", slot: 0, token: "t", time: now }]);
log("R0", [{ type: "ended", status: "done", time: now }]);

const token = "s".repeat(32), browser = useBrowser(), headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
let hub, base, beat;
const putAll = () => Promise.all(SESSIONS.map(([id, name, cwd, x]) => fetch(`${base}/agent/${id}`, { method: "PUT", headers, body: JSON.stringify({ name, named: true, cwd, busy: id === "S-w" || id === "S-orch", messages: [], ...x }) })));
test.before(async () => {
	hub = await startRemoteHub({ token, port: 0, transports: [], termSocket: join(dir, "term.sock"), plugins: [groupsHub({ runsDir, tickMs: 100 })] });
	base = `http://127.0.0.1:${hub.port}`;
	await putAll(); beat = setInterval(putAll, 3000);
});
test.after(async () => { clearInterval(beat); await fetch(`${base}/api/term/quit`, { method: "POST", headers }).catch(() => {}); await hub.close(); });

const LAYOUTS = [["iphone", { width: 402, height: 874 }], ["ipad", { width: 1180, height: 820 }], ["monitor", { width: 1920, height: 1080 }]];
const PAGES = {
	v1: { path: "/v1/", list: "#sessions", row: id => `#sessions .row[data-id="${id}"]`, head: "#sessions .row-wrap.head[data-group]", show: () => setDrawer(true) },
	v2: { path: "/v2/", list: "#rows", row: id => `#rows .row[data-id="${id}"]`, head: "#rows .row.head[data-group]", show: () => document.body.classList.add("show-side") },
};
const read = (page, list) => page.evaluate(l => [...document.querySelector(l).querySelectorAll(".ghead,.row-group,.row[data-id]")]
	.map(el => el.dataset.id ? `${el.dataset.id}:${el.textContent.replace(/\s+/g, " ").trim()}` : `# ${el.textContent.replace(/\s+/g, " ").trim()}`), list);
for (const [pageName, P] of Object.entries(PAGES)) for (const [device, viewport] of LAYOUTS) {
	test(`${pageName} ${device} ${viewport.width}: the meta session's row is its group (drawn once), sessions under it, subagents, run state, no todo; no-group last; drag sets the parent`, async t => {
		await fetch(`${base}/api/groups/parent`, { method: "POST", headers, body: JSON.stringify({ session: "S-hub", parent: "" }) });
		const page = await newPage(t, { viewport, colorScheme: "dark" }), errors = [];
		page.on("pageerror", e => errors.push(e.message));
		await page.goto(`${base}${P.path}#token=${token}`);
		await page.waitForFunction(sel => document.querySelector(sel)?.textContent.includes("build: review 2/3"), P.row("S-phi"), { timeout: 20000 });
		const side = await read(page, P.list), at = id => side.findIndex(s => s.startsWith(id + ":"));
		assert.ok(!side.some(s => s.startsWith("#")), `no header rows: ${side.join(" | ")}`);
		assert.deepEqual([at("S-phi") - at("S-orch"), at("S-w") - at("S-orch")], [1, 2], `tools, then its session, then its subagent: ${side.join(" | ")}`);
		assert.ok(at("S-life") >= 0 && at("S-hub") > Math.max(at("S-life"), at("S-w")), `life is one row; hub (no group) after every group: ${side.join(" | ")}`);
		assert.equal(side.filter(s => /^[^:]*:tools\b/.test(s)).length, 1, "the meta session's name once");
		assert.equal(at("S-old"), -1, "a finished subagent leaves the sidebar");
		assert.match(side[at("S-phi")], /build: review 2\/3/); assert.doesNotMatch(side.join(" "), /todo/, "no todo on rows");
		const depth = id => page.locator(P.row(id)).evaluate(el => Number(el.closest('[style*="--depth"]').style.getPropertyValue("--depth")));
		assert.deepEqual([await depth("S-orch"), await depth("S-phi"), await depth("S-w"), await depth("S-life"), await depth("S-hub")], [0, 1, 2, 0, 0]);
		assert.ok(await page.locator(`${P.row("S-orch")} .spin, ${P.row("S-orch")} .state.working`).count() > 0, "the busy meta session's spinner is on its own row");
		const name = await page.locator(`${P.row("S-phi")} .title, ${P.row("S-phi")} b`).first().evaluate(el => [el.scrollWidth, el.clientWidth]);
		assert.ok(name[0] <= name[1] + 1, `the name "phi" is not cut (${name})`);
		await page.evaluate(P.show);
		await page.waitForFunction(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(), k = r && `${r.left},${r.top}`, was = window.__sideAt; window.__sideAt = k; return r && r.left >= 0 && r.right <= innerWidth && k === was; }, P.row("S-hub"), { polling: 100 });
		if (process.env.PHI_SHOTS === "1") { mkdirSync(join(homedir(), ".phi/shots"), { recursive: true }); await page.screenshot({ path: join(homedir(), `.phi/shots/board-agents-${pageName}-${viewport.width}.png`) }); }
		// 12-15: a redraw can replace the rows mid-drag and the drop misses (as phi #26): drag again until the hub records
		// the parent, bounded by a deadline.
		const target = `${P.head}${pageName === "v1" ? ':has(.row[data-id="S-orch"])' : '[data-id="S-orch"]'}`;
		const parented = () => page.waitForFunction(async t => (await (await fetch("/api/groups", { headers: { authorization: "Bearer " + t } })).json()).sessions.find(s => s.id === "S-hub")?.parent === "S-orch", token, { timeout: 3000 }).then(() => true, () => false);
		for (const end = Date.now() + 30_000; ;) {
			await page.locator(P.row("S-hub")).dragTo(page.locator(target));
			if (await parented()) break;
			assert.ok(Date.now() < end, "the drag never set the parent");
		}
		// @passes-on-base flake fix. After the drag, hub is one of tools' sessions: depth 1, inside tools' block (after it, before the next top row).
		// The order among a group's sessions is not promised (the 12-15 nightly had hub after w), so it is not checked.
		await page.waitForFunction(l => { const rows = [...document.querySelector(l).querySelectorAll(".row[data-id]")], ids = rows.map(el => el.dataset.id), d = el => Number(el.closest('[style*="--depth"]')?.style.getPropertyValue("--depth") || 0);
			const o = ids.indexOf("S-orch"), h = ids.indexOf("S-hub"); if (o < 0 || h <= o || d(rows[h]) !== 1) return false;
			return rows.slice(o + 1, h).every(el => d(el) >= 1); }, P.list, { timeout: 10000, polling: 100 });
		assert.deepEqual(errors, []);
	});
}
