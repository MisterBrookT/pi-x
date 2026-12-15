// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 11-10 (via 4u): "for you and subagents change their shortcut, 4u items use down arrow, because that's more frequent."
// ↓ on an empty input focuses the 4u strip's first item; the subagent line keeps only ←.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";
import { createJiti } from "jiti";
import { fleetThroughWrapper } from "../helpers/fleet-line.mjs";

const DOWN = "\x1b[B", LEFT = "\x1b[D";

async function mac(t, draft) {
	const { addLive } = await import("../../plugins/foryou/live-strip.ts");
	const d = mkdtempSync(join(tmpdir(), "phi-fy-down-")); 	addLive(d, { source: "WeChat: A", sourceKey: "wechat:a", why: "First ask" });
	const handlers = {}, widgets = [];
	const pi = { registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, getActiveTools: () => [], setActiveTools() {}, on: (e, h) => { (handlers[e] ??= []).push(h); }, sendUserMessage() {} };
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000, answer: async () => "ok", badge: () => {} });
	let input;
	const ctx = { mode: "tui", hasUI: true, cwd: "/nd", isIdle: () => true, sessionManager: { getSessionId: () => "phi-foryou" },
		ui: { select: async () => undefined, input: async () => undefined, notify() {}, setWidget: (k, v) => widgets.push([k, typeof v === "function" ? v({ requestRender() {} }, { fg: (_c, s) => s }).render(72) : v]), setEditorText() {}, getEditorText: () => draft, onTerminalInput: fn => { input = fn; return () => { input = undefined; }; } } };
	for (const s of handlers.session_start) await s({}, ctx);
	await new Promise(r => setTimeout(r, 10));
	t.after(() => handlers.session_shutdown.forEach(fn => fn({}, ctx)));
	return { key: k => input?.(k), live: () => widgets.filter(([k]) => k === "foryou-live").at(-1)?.[1]?.slice(1) ?? [] };
}


test("11-10 brook: ↓ on an empty Mac input focuses the 4u strip's first item", async t => {
	const f = await mac(t, "");
	assert.deepEqual(f.key(DOWN), { consume: true });
	assert.match(f.live().find(l => l.startsWith("›")) ?? "", /First ask/);
});

test("11-10 brook: ↓ with text in the Mac input stays the editor's", async t => {
	const f = await mac(t, "draft");
	assert.equal(f.key(DOWN), undefined);
	assert.ok(!f.live().some(l => l.startsWith("›")));
});

// brook 12-15: pi-subagents is the npm package; Phi's wrapper (plugins/subagents/fleet-line.ts) keeps ↓ away from it.
test("11-10 brook: the subagent line no longer takes ↓; ← still selects it, then ↓ moves in its roster", t => {
	const h = fleetThroughWrapper(); t.after(h.dispose);
	h.f.entries = [{ key: "x", state: "running", tokens: 1 }];
	assert.equal(h.key(DOWN), undefined, "↓ is 4u's");
	assert.equal(h.f.active, false);
	assert.deepEqual(h.key(LEFT), { consume: true });
	assert.equal(h.f.active, true);
	assert.ok(h.lines().some(l => l.includes("↑↓/jk select")), "the roster shows");
	assert.deepEqual(h.key(DOWN), { consume: true }, "inside the roster ↓ selects");
});
