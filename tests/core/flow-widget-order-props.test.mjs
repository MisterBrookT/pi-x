// @area ui-mac @speed commit
// @passes-on-base invariant check of the fixed widget order (a67a4c75, d58677e1, 11-05/11-09); no behaviour change
// brook 2026-12-10 (invariants report #12): "Mac footer slots and widget order are a fixed total order". Property: any
// sequence of shows, updates and hides of the ordered widgets, in any order, leaves Pi's widget map (insertion order,
// every set re-inserts at the end) holding exactly the shown keys, in WIDGET_ORDER, each with its latest content.
// Subsumes the todo-above-4u example in flow-decisions.test.mjs (brook 11-05).
import test from "node:test";
import assert from "node:assert/strict";
import { check, fc } from "../helpers/props.mjs";
import { setOrderedWidget, widgetOrder } from "../../plugins/core/widget-order.ts";
await import("../../plugins/foryou/phi-registrations.ts"); // a plugin row (4u) registers its slot
const WIDGET_ORDER = widgetOrder();

const fakeUi = () => { const m = new Map(); return { m, setWidget(k, v) { m.delete(k); if (v !== undefined) m.set(k, v); } }; };

test("any show/update/hide sequence keeps the shown widgets in WIDGET_ORDER with their latest content", () => {
	const op = fc.record({ key: fc.constantFrom(...WIDGET_ORDER), show: fc.boolean(), n: fc.nat(99) });
	check(fc.property(fc.array(op, { maxLength: 30 }), ops => {
		const ui = fakeUi(), want = new Map();
		for (const { key, show, n } of ops) {
			const content = show ? `${key}:${n}` : undefined;
			setOrderedWidget(ui, key, content);
			if (content === undefined) want.delete(key); else want.set(key, content);
			const shown = WIDGET_ORDER.filter(k => want.has(k));
			assert.deepEqual([...ui.m.keys()], shown, "fixed order");
			for (const k of shown) assert.equal(ui.m.get(k), want.get(k), `${k} latest content`);
		}
	}), 500);
});
