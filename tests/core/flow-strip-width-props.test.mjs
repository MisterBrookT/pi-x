// @area ui-mac @speed commit
// brook 2026-12-09 (refactor phase 4): bug class "a TUI line wider than its pane" (722a17a2 tool panel lines past the
// terminal width; 9dcc9eea stale width crashed pi; 0c64c4dd footer overflow crash on narrow panes). Pi throws when a
// rendered line is wider than the terminal, so every strip line must fit, for any text (CJK, emoji, accents) and width.
// Counterexample found by this property: wordCut("中", 1) returned "中" (2 columns): its hard cut counted code points.
import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { check, fc } from "../helpers/props.mjs";
import { todoNowLine, wordCut, workLine } from "../../plugins/shared/strip-render.ts";

const text = fc.string({ unit: fc.constantFrom("a", "b", " ", "中", "文", "😀", "é", "e\u0301", "…", ",", "x"), maxLength: 30 });
const width = fc.integer({ min: 1, max: 60 });

test("wordCut never returns more columns than asked", () => {
	check(fc.property(text, width, (t, w) => { assert.ok(visibleWidth(wordCut(t, w)) <= w, JSON.stringify([t, w, wordCut(t, w)])); }), 1000);
});

test("todo line and work line fit the pane", () => {
	check(fc.property(text, width, fc.nat(9), (now, w, done) => {
		assert.ok(visibleWidth(todoNowLine({ done, total: 9, now }, w)) <= w);
	}));
	const row = fc.record({ agent: fc.constantFrom("worker", "scout"), task: text, model: fc.constantFrom("opus 5.5", "gpt-6.1-sol", "anthropic/claude-sonnet-5"), startedAt: fc.nat(1e6) });
	check(fc.property(fc.array(row, { maxLength: 4 }), fc.option(text, { nil: undefined }), width, (rows, status, w) => {
		const l = workLine(rows, status, w, 2e6, false);
		if (l !== undefined) assert.ok(visibleWidth(l) <= w, JSON.stringify([l, w]));
	}));
});
