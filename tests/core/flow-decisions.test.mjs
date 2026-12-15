// @area 4u @speed pr
// @passes-on-base 12-10: widget-order examples moved to the property in flow-widget-order-props.test.mjs; earlier: brook 12-03 strip wording update (failing-first check is tests/core/flow-mac-phone-strip.test.mjs)
// brook's settled decisions. Each rule is the comment and the name of its test (date and brook's words); a later change that brings one back fails here.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setOrderedWidget, widgetOrder } from "../../plugins/core/widget-order.ts";
await import("../../plugins/foryou/registrations.ts"); // 4u registers its row after the todo list (brook 12-10 repo split)
const WIDGET_ORDER = widgetOrder();
import { renderTodoList } from "../../plugins/todo/todo-list.ts";
import * as __m1 from "../../plugins/foryou/for-you-list.ts";
const { forYouLines } = __m1;
import { parseVerdict, judgePrompt } from "../../plugins/foryou/proactive.ts";
import * as __m2 from "../../plugins/foryou/proactive-store.ts";
const { cardChoices } = __m2;
import * as __m3 from "../../plugins/foryou/index.ts";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
{ const { createJiti: cj } = await import("jiti"); (await cj(import.meta.url).import("../../plugins/shared/strip-registry.ts")).applyStripPreset("full", false); }
const { unfinishedLines } = __m3;

const src = path => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// Pi's widget map: insertion order, every set re-inserts the key at the end.
const fakeUi = () => { const m = new Map(); return { m, setWidget(k, v) { m.delete(k); if (v !== undefined) m.set(k, v); } }; };
const row = (id, who, gist, extra = {}) => ({ id, kind: "card", who, gist, full: gist, source: `Feishu: ${who}`, at: Date.now(), urgent: false, ...extra });
const stripRows = [row("a", "Ann", "Reply about the deck", { due: "2026-11-09" }), row("b", "Bo", "Send wallet address")];

// Rule (brook 11-05): 'the todo widget is always above the 4u strip', whatever order the widgets were added
test("11-05 brook: 'the todo widget is always above the 4u strip', whatever order the widgets were added", () => {
	// The order itself (any sequence of sets) is the property in flow-widget-order-props.test.mjs; here: todo above 4u, and both go through it.
	assert.ok(WIDGET_ORDER.indexOf("phi-todo") < WIDGET_ORDER.indexOf("foryou-live"));
	for (const [file, key] of [["plugins/todo/index.ts", "phi-todo"], ["plugins/foryou/index.ts", "foryou-live"]]) {
		assert.match(src(file), new RegExp(`setOrderedWidget\\(ctx\\.ui, "${key}"`), `${file} sets ${key} through the fixed order`);
		assert.doesNotMatch(src(file), new RegExp(`setWidget\\??\\.?\\(\\s*"${key}"`), `${file} never sets ${key} directly`);
	}
});

// Rule (brook 11-09): 'subagent and 4u shortcuts collide, both use the down arrow', every shortcut around the input does exactly one thing
test("11-09 brook: 'subagent and 4u shortcuts collide, both use the down arrow', every shortcut around the input does exactly one thing", async () => {
	const { readdirSync, readFileSync, statSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { KEYMAP } = await import("../../plugins/shared/keymap.ts");
	// brook 2026-12-10 (repo split): a plugin registers its own keys; foryou's come with its strip pieces.
	assert.doesNotMatch(readFileSync(new URL("../../plugins/shared/keymap.ts", import.meta.url), "utf8"), /owner: "foryou"/, "the base keymap names no 4u key");
	await import("../../plugins/foryou/registrations.ts");
	const root = new URL("../..", import.meta.url).pathname;
	const files = d => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") && !p.endsWith(".d.ts") ? [p] : []; });
	const consts = { CARD_KEY: "super+shift+y", FOLD_KEY: "ctrl+\\", FLEET_OPEN_SHORTCUT: "ctrl+alt+f" };
	// Global shortcuts: every registerShortcut in Phi and pi-subagents.
	const found = [];
	for (const f of [...files(join(root, "plugins")), ...files(join(root, "node_modules/pi-subagents/src"))]) {
		for (const m of readFileSync(f, "utf8").matchAll(/registerShortcut\(\s*("([^"]+)"|([A-Z_]+))/g)) {
			const key = m[2] ?? consts[m[3]];
			if (m[3] && !key && /foregroundDetach/.test(m[0])) continue;
			assert.ok(key, `unknown shortcut const ${m[3]} in ${f}`);
			found.push({ key, context: "global", file: f });
		}
	}
	// Empty-input keys: who reacts to an arrow on an empty input.
	const fy = readFileSync(join(root, "plugins/foryou/index.ts"), "utf8");
	const fleet = readFileSync(join(root, "node_modules/pi-subagents/src/tui/fleet-status.js"), "utf8");
	if (/matchesKey\(data, "down"\)[^\n]*getEditorText\(\)/.test(fy)) found.push({ key: "down", context: "empty-input", file: "foryou" });
	// brook 12-15: pi-subagents (npm, unpatched) reacts to ↓ and ←; Phi's fleet-line.ts drops ↓ before it while its line is closed.
	const act = fleet.match(/activates = ([^;]+);/)?.[1] ?? "";
	const dropsDown = /!open && matchesKey\(data, "down"\)/.test(readFileSync(join(root, "plugins/subagents/fleet-line.ts"), "utf8"));
	for (const k of ["down", "left"]) if (act.includes(`matchesKey(data, "${k}")`) && !(k === "down" && dropsDown)) found.push({ key: k, context: "empty-input", file: "pi-subagents" });
	for (const k of [...found, ...KEYMAP]) {
		const same = [...found, ...KEYMAP].filter(o => o.key === k.key && o.context === k.context);
		const owners = new Set(same.map(o => o.owner ?? o.file));
		assert.ok(owners.size <= 2 && same.filter(o => !o.owner).length <= 1 && KEYMAP.filter(o => o.key === k.key && o.context === k.context).length <= 1, `${k.key} (${k.context}) is bound twice: ${[...owners]}`);
	}
	for (const f of found) assert.ok(KEYMAP.some(k => k.key === f.key && k.context === f.context), `${f.key} (${f.context}) from ${f.file} is missing from shared/keymap.ts`);
	// brook 11-10: "4u items use down arrow, because that's more frequent"; subagents keep only ←.
	assert.equal(KEYMAP.find(k => k.key === "down").owner, "foryou", "↓ belongs to the 4u strip");
	assert.equal(KEYMAP.find(k => k.key === "left").owner, "pi-subagents", "← stays the subagent line's");
	assert.ok(dropsDown, "pi-subagents no longer gets ↓ on an empty input");
});

// Rule (brook 11-09): 'weekly filter review, together with memory', one weekly card, Sunday 20:00 by default: what the filter forwarded/dropped per chat (keep or change each rule) and the open memory proposals (Save / Don't save)
test("11-09 brook: 'weekly filter review, together with memory', one weekly card, Sunday 20:00 by default: what the filter forwarded/dropped per chat (keep or change each rule) and the open memory proposals (Save / Don't save)", async () => {
	const { DEFAULT_AT, weekCard, lastSlot } = await import("../../plugins/foryou/filter-review.ts");
	assert.equal(DEFAULT_AT, "Sat 20:00");
	assert.equal(new Date(lastSlot(DEFAULT_AT, Date.parse("2026-11-10T00:00:00Z")) + 8 * 3_600_000).toISOString(), "2026-11-07T20:00:00.000Z", "Saturday 20:00 Shanghai (brook 11-09: Sat, was Sun)");
	// brook 11-11: memory left the weekly card ("not in 4u, instead, they should just as a normal question").
	const c = weekCard([{ source: "Group A", sourceKey: "g", passed: 1, dropped: 3 }]);
	assert.match(c.title, /^Weekly review: 1 forwarded, 3 dropped$/);
	assert.match(c.prepared, /Group A: 1 forwarded, 3 dropped \(filter decides\)/);
	assert.doesNotMatch(c.prepared + c.why, /Memory|Don't save/);
	assert.deepEqual(c.choices.map(x => x.label), ["Keep all rules", "Change some"]);
	assert.deepEqual((await import("../../plugins/core/config.ts")).configDefaults().knobs["4u"].weeklyAt, { day: "Sat", time: "20:00" }, "no 'when?' card: the config default applies (brook 11-09)");
	assert.doesNotMatch(JSON.stringify(c), /·/);
});


// Rule (brook 11-09): the weekly review card also comes only at its slot (Sat 20:00), never caught up on a restart
test("11-09 brook: the weekly review card also comes only at its slot (Sat 20:00), never caught up on a restart", async () => {
	const { reviewDue } = await import("../../plugins/foryou/filter-review.ts");
	const sh = s => Date.parse(s + "+08:00");
	assert.equal(reviewDue({}, sh("2026-11-07T20:01:00"), "Sat 20:00"), true);
	assert.equal(reviewDue({}, sh("2026-11-08T16:56:00"), "Sat 20:00"), false, "Sunday restart: no late card");
});

// Why "later" survived 6f2ebe7 / 9a685a5 / 366b28c / d58677e: each removed a visible button or word but kept the mechanism
// (statuses "later"/"waiting" + wakeAt in isOpen, remindItem, the 6 h stale park, the strip filtered to needsYou and grouped
// per line), and the tests only grepped the word. This test checks the mechanism: data in, every open loop out.

// Rule (brook 11-09): "no rest rule on weekends". Saturday and Sunday have no 18:00 wrap-up warning and no 20:00 work block;
// weekdays stay. Knob health.days (brook 11-19, was restDays), default "Mon-Fri" (words, not numbers). A night belongs to the evening it starts.
test("11-09 brook: 'no rule on weekends': Sunday evening is free, Monday evening counts; health.days = Mon-Fri", async t => {
	const { tempKnobsHome } = await import("../helpers/knobs-file.mjs"); tempKnobsHome(t);
	const { isEvening, loadConfig } = await import("../../plugins/health/rules.ts"), { configDefaults, parseConfig } = await import("../../plugins/core/config.ts");
	assert.deepEqual(configDefaults().knobs.health.days, ["Mon", "Tue", "Wed", "Thu", "Fri"]);
	const c = loadConfig(), at = (y, m, d, h, mi) => new Date(y, m - 1, d, h, mi);
	// 2026-11-08 is a Sunday, 11-09 a Monday, 11-07 a Saturday.
	assert.equal(isEvening(at(2026, 11, 8, 20, 30), c), false, "Sunday 20:30 free");
	assert.equal(isEvening(at(2026, 11, 7, 20, 30), c), false, "Saturday 20:30 free");
	assert.equal(isEvening(at(2026, 11, 9, 2, 0), c), false, "Monday 02:00 is Sunday's night: free");
	assert.equal(isEvening(at(2026, 11, 8, 18, 30), c), false, "no Sunday 18:00 warning");
	assert.equal(isEvening(at(2026, 11, 9, 20, 30), c), true, "Monday 20:30 evening");
	assert.equal(isEvening(at(2026, 11, 10, 2, 0), c), true, "Tuesday 02:00 is Monday's night");
	assert.equal(isEvening(at(2026, 11, 9, 18, 30), c), true, "Monday 18:30 warns");
	parseConfig({ knobs: { health: { days: ["Mon", "Thu"] } } }); assert.throws(() => parseConfig({ knobs: { health: { days: [1, 5] } } }), /one of Sun/, "words, not numbers");
});