// @area ui-phone @speed commit
// @passes-on-base 12-13: the keymap became Otty's in the base (phi #301), which keeps its own keymap test; this file keeps only
// what 4u adds to it
// brook 2026-12-04: "⌘⇧F opens the Feed (shortcut conflict) ... Add a test that fails if two actions share a shortcut."
// brook 2026-12-13: "4u Feed key: ⌘⇧O -> ⌘⇧E (phi's Otty keymap makes ⌘⇧O Open quickly)."
// Rule: 4u's Feed row (plugins/foryou, keyAdd) is ⌘⇧E on a Mac and an iPad keyboard and clashes with no base key, fallbacks included.
import test from "node:test";
import assert from "node:assert/strict";

const src = (await import("../../../plugins/remote/web/core/js/14-keymap.ts")).default;
const fyFeed = "keyAdd('inspector',['feed','Feed','The 4u feed (the inspector Feed tab)','global',['Meta+Shift+KeyE'],1]);";
const doc = { documentElement: { classList: { contains: c => c === "is-mac-app" }, dataset: {} }, activeElement: null };
const api = new Function("localStorage", "addEventListener", "document", "navigator", "window", src + fyFeed + "\nreturn {keyMatch,keyConflicts};")(
	{}, undefined, doc, { userAgent: "Macintosh", maxTouchPoints: 0 }, { parent: null });
const ev = o => ({ ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, code: "", key: "", keyCode: 0, ...o });

test("4u's Feed row is the one the plugin adds, ⌘⇧E, and clashes with nothing", async () => {
	assert.ok((await import("../../../plugins/foryou/web/js/02b-foryou-hooks.ts")).default.includes(fyFeed), "the test adds the same row as the plugin");
	assert.deepEqual(api.keyConflicts(), []);
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "KeyE", key: "E" }), "global"), "feed");
	assert.equal(api.keyMatch(ev({ metaKey: true, shiftKey: true, code: "", key: "e" }), "global"), "feed", "iPadOS may leave code empty");
});
