// @area ui-phone @speed commit
// brook 2026-12-04: "⌘⇧F opens the Feed (shortcut conflict)". "One keymap table (shortcut -> action) as the single source of
// truth, used by every key handler; delete the scattered key checks. Add a test that fails if two actions share a shortcut,
// for Mac and iPad hardware keyboards (metaKey, plus how iPadOS Safari reports keys: check e.key vs e.code with Shift held,
// e.g. 'F' vs 'f')."
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const src = (await import("../../../plugins/remote/web/core/js/14-keymap.ts")).default;
const store = {};
// 4u adds its Feed row from plugins/foryou (keyAdd); the conflict check covers the page as installed.
const fyFeed = "keyAdd('inspector',['feed','Feed','The 4u feed (the inspector Feed tab)','global',['Meta+Shift+KeyE'],1]);";
assert.ok((await import("../../../plugins/foryou/web/js/02b-foryou-hooks.ts")).default.includes(fyFeed));
const api = new Function("localStorage", "addEventListener", src + fyFeed + "\nreturn {KEYMAP,keyCombo,keyMatch,keyIs,keyConflicts,keymapReset,keyExpand};")(store, undefined);
const ev = (o) => ({ ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, code: "", key: "", keyCode: 0, ...o });

test("no two actions share a shortcut (⌘ and Ctrl both expanded; read keys separate from modifier keys)", () => {
	assert.deepEqual(api.keyConflicts(), []);
	const dup = [...api.KEYMAP, { id: "x", scope: "global", keys: ["Meta+Shift+KeyF"] }];
	assert.match(api.keyConflicts(dup).join(), /Meta\+Shift\+KeyF: files and x/, "the check itself catches a clash");
});

test("⌘⇧F is Files on a Mac and on an iPad hardware keyboard, whatever e.key says", () => {
	for (const e of [
		{ metaKey: true, shiftKey: true, code: "KeyF", key: "f" }, // Mac Chrome/Safari
		{ metaKey: true, shiftKey: true, code: "KeyF", key: "F" }, // Shift held: capital key
		{ metaKey: true, shiftKey: true, code: "", key: "F" }, // iPadOS Safari may leave code empty
		{ metaKey: true, shiftKey: true, code: "", key: "f" },
		{ ctrlKey: true, shiftKey: true, code: "KeyF", key: "F" }, // a PC keyboard
	]) assert.equal(api.keyMatch(ev(e), "global"), "files", JSON.stringify(e));
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "KeyE", key: "E" }), "global"), "feed");
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "KeyI", key: "I" }), "global"), "inspector");
	assert.equal(api.keyMatch(ev({ metaKey: true, code: "", key: ",", keyCode: 188 }), "global"), "settings", "iPad ⌘, with keyCode only");
	assert.equal(api.keyMatch(ev({ shiftKey: true, code: "Enter", key: "Enter" })), "newline", "Shift+Enter belongs to the text field");
	assert.equal(api.keyMatch(ev({ shiftKey: true, code: "Enter", key: "Enter" }), "global"), "", "no global action takes Shift+Enter");
});

test("a Settings override cannot steal another action's key", () => {
	store.phiShortcuts = JSON.stringify({ feed: "KeyF" }); api.keymapReset();
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "KeyF" }), "global"), "files", "Files keeps ⌘⇧F");
	assert.deepEqual(api.keyConflicts(), []);
	store.phiShortcuts = JSON.stringify({ feed: "KeyG" }); api.keymapReset();
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "KeyG" }), "global"), "feed");
	delete store.phiShortcuts; api.keymapReset();
});

test("no phone-page script checks shortcut keys itself (they go through KEYMAP)", () => {
	const root = new URL("../../../plugins/remote/web/", import.meta.url).pathname, bad = [];
	const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith(".ts") && !p.endsWith("14-keymap.ts")) {
		const s = readFileSync(p, "utf8");
		// a modifier test next to a letter/code test = a private shortcut
		for (const m of s.matchAll(/(e\.metaKey|e\.ctrlKey|mod)&&[^;{}]{0,60}?(e\.key(\.toLowerCase\(\))?|e\.code|\bk)\s*===?\s*'(Key[A-Z]|[a-z0-9,;.=+-])'/g)) bad.push(p.slice(root.length) + ": " + m[0].slice(0, 80));
	} } };
	walk(root);
	assert.deepEqual(bad, []);
});

// brook 2026-12-08: "Shortcuts like Ghostty. iPadOS owns Cmd+W/N/T/Q/H in web apps (the page never sees them), so closeTab
// moves from Mod+KeyW to Ctrl+KeyW. Add ⌘[ / ⌘] = previous/next pane and ⌘⇧Enter = zoom. Add a test that no keymap entry
// binds a key iPadOS reserves (Meta+KeyW/N/T/Q/H/Tab)."
test("no shortcut binds a key iPadOS keeps for itself; close tab is ⌃W, ⌘[ ⌘] switch panes, ⌘⇧↩ zooms", () => {
	const reserved = ["Meta+KeyW", "Meta+KeyN", "Meta+KeyT", "Meta+KeyQ", "Meta+KeyH", "Meta+Tab"];
	const bad = api.KEYMAP.flatMap(x => x.keys.flatMap(k => api.keyExpand(k)).filter(c => reserved.includes(c)).map(c => x.id + ": " + c));
	assert.deepEqual(bad, []);
	assert.equal(api.keyMatch(ev({ ctrlKey: true, code: "KeyW", key: "w" })), "closeTab");
	assert.equal(api.keyMatch(ev({ metaKey: true, key: "[" })), "prevPane", "iPad with no e.code");
	assert.equal(api.keyMatch(ev({ metaKey: true, code: "BracketRight", key: "]" })), "nextPane");
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "Enter", key: "Enter" })), "zoomPane");
});
