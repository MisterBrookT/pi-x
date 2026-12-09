// @area 4u @speed pr
// @passes-on-base setup only: an unused empty inbox.jsonl is no longer written (old-file migration deleted)
// brook 12-05: "it should be general". Every Mac TUI session draws the 4u strip and handles its keys
// (↓ focuses, Enter puts the chip in THAT session's input, which expands on send); only the 4u session keeps
// 4u's own jobs: the Otty badge and the asks-pointer widget.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../../plugins/foryou/index.ts";

const DOWN = "\x1b[B";

async function session(t, id) {
	const { addLive } = await import("../../plugins/foryou/live-strip.ts");
	const d = mkdtempSync(join(tmpdir(), "phi-fy-every-")); 	addLive(d, { source: "WeChat: A", sourceKey: "wechat:a", why: "First ask" });
	const handlers = {}, widgets = [], badges = [];
	let editor = "";
	const pi = { registerTool() {}, registerShortcut() {}, registerCommand() {}, registerMessageRenderer() {}, registerMarkdownTransformer() {}, sendMessage() {}, getActiveTools: () => [], setActiveTools() {}, on: (e, h) => { (handlers[e] ??= []).push(h); }, sendUserMessage() {} };
	register(pi, { dir: d, sessions: async () => [{ id: "s2", name: "x", asks: "Q?" }], cardPollMs: 60_000, badge: b => badges.push(b) });
	let input;
	const ctx = { mode: "tui", hasUI: true, cwd: "/nd", isIdle: () => true, sessionManager: { getSessionId: () => id },
		ui: { notify() {}, setWidget: (k, v) => widgets.push([k, typeof v === "function" ? v({ requestRender() {} }, { fg: (_c, s) => s }).render(72) : v]), setEditorText: s => { editor = s; }, getEditorText: () => editor, onTerminalInput: fn => { input = fn; return () => { input = undefined; }; } } };
	for (const s of handlers.session_start) await s({}, ctx);
	await new Promise(r => setTimeout(r, 20));
	t.after(() => handlers.session_shutdown.forEach(fn => fn({}, ctx)));
	const send = async text => { for (const h of handlers.input) { const r = await h({ text, source: "interactive" }, ctx); if (r?.action === "transform") return r.text; } return text; };
	return { key: k => input?.(k), editor: () => editor, send, badges, keys: () => widgets.map(([k]) => k), live: () => widgets.filter(([k]) => k === "foryou-live").at(-1)?.[1]?.slice(1) ?? [] };
}

test("12-05 brook: ↓ on an empty input focuses the 4u strip in a normal session", async t => {
	const f = await session(t, "plain-session");
	assert.ok(f.live().length, "the strip is drawn");
	assert.deepEqual(f.key(DOWN), { consume: true });
	assert.match(f.live().find(l => l.startsWith("›")) ?? "", /First ask/);
});

test("12-05 brook: a picked item becomes a chip in a normal session's input and expands on send", async t => {
	const f = await session(t, "plain-session");
	f.key(DOWN); f.key("\r");
	const chip = f.editor();
	assert.ok(chip.trim(), "the chip is in this session's input");
	const sent = await f.send(chip + "do it");
	assert.notEqual(sent, chip + "do it", "the chip expands to the item");
	assert.match(sent, /First ask/);
});

test("12-05 brook: the badge and asks pointer run only in the 4u session", async t => {
	const plain = await session(t, "plain-session");
	assert.deepEqual(plain.badges, []);
	assert.ok(!plain.keys().includes("foryou-asks"));
	const fy = await session(t, "phi-foryou");
	assert.deepEqual(fy.badges, [true]);
	assert.ok(fy.keys().includes("foryou-asks"));
});
