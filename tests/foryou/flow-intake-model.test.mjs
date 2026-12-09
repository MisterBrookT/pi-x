// @area 4u @speed commit
// brook 2026-12-09 (refactor phase 5): invariants of 4u intake (docs/method/4u-intake.md), checked model-based
// (fast-check commands) against the real intake() on a scratch foryou.db:
//  I1 at most one open item per source+key; I2 add on an open key updates it (same id), never a second item;
//  I3 resolve closes it, then add opens a new id; I4 restore (brook's undo of a ×) never makes a second open item.
// Counterexample found by this test: resolve, add again, then restore the first id -> two open items on one key
// (restoreItem reopened any closed item). Fixed in plugins/foryou/items.ts restoreItem.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, fc } from "../helpers/props.mjs";

const dir = mkdtempSync(join(tmpdir(), "4u-model-"));
process.env.PHI_PROACTIVE_DIR = dir;
const { intake } = await import("../../plugins/foryou/intake.ts");
const { restoreItem } = await import("../../plugins/foryou/items.ts");
const { openItems, db } = await import("../../plugins/foryou/db.ts");

const KEYS = ["k1", "k2"], SOURCES = ["ml", "ci"];
const openOn = (s, k) => openItems(dir).filter(i => i.source_key === `intake:${s}:${k}`);

class Add { constructor(s, k, t) { Object.assign(this, { s, k, t }); }
	check() { return true; }
	run(m) {
		const r = intake({ op: "add", source: this.s, key: this.k, text: this.t });
		const cur = m.open.get(`${this.s}:${this.k}`);
		if (cur) { assert.equal(r.id, cur.id); assert.equal(r.status, cur.text === this.t ? "unchanged" : "updated"); cur.text = this.t; }
		else { assert.equal(r.status, "added"); assert.ok(!m.ids.has(r.id)); m.ids.add(r.id); m.open.set(`${this.s}:${this.k}`, { id: r.id, text: this.t }); }
		m.closed.delete(r.id);
	}
	toString() { return `add(${this.s},${this.k},${this.t})`; } }
class Resolve { constructor(s, k) { Object.assign(this, { s, k }); }
	check() { return true; }
	run(m) {
		const r = intake({ op: "resolve", source: this.s, key: this.k }), cur = m.open.get(`${this.s}:${this.k}`);
		if (!cur) { assert.equal(r.status, "not_found"); return; }
		assert.deepEqual(r, { id: cur.id, status: "resolved" });
		m.open.delete(`${this.s}:${this.k}`); m.closed.set(cur.id, { key: `${this.s}:${this.k}`, text: cur.text });
	}
	toString() { return `resolve(${this.s},${this.k})`; } }
class Restore { constructor(i) { this.i = i; }
	check(m) { return m.closed.size > 0; }
	run(m) {
		const [id, c] = [...m.closed][this.i % m.closed.size];
		const ok = restoreItem(id);
		// The model: a restore is allowed only while nothing else is open on that key.
		const free = !m.open.has(c.key);
		assert.equal(ok, free, `restore ${id} with ${free ? "no" : "an"} open item on ${c.key}`);
		if (ok) { m.open.set(c.key, { id, text: c.text }); m.closed.delete(id); }
	}
	toString() { return `restore(#${this.i})`; } }

const cmds = [
	fc.tuple(fc.constantFrom(...SOURCES), fc.constantFrom(...KEYS), fc.constantFrom("one", "two")).map(([s, k, t]) => new Add(s, k, t)),
	fc.tuple(fc.constantFrom(...SOURCES), fc.constantFrom(...KEYS)).map(([s, k]) => new Resolve(s, k)),
	fc.nat(5).map(i => new Restore(i)),
];

test("intake model: one open item per key; resolve/add/restore keep it so", () => {
	check(fc.property(fc.commands(cmds, { maxCommands: 25 }), seq => {
		db(dir).exec("DELETE FROM items");
		const m = { open: new Map(), closed: new Map(), ids: new Set() };
		fc.modelRun(() => ({ model: m, real: {} }), seq);
		for (const s of SOURCES) for (const k of KEYS) assert.ok(openOn(s, k).length <= 1, `I1 ${s}:${k}`);
		assert.equal(openItems(dir).filter(i => i.source_key.startsWith("intake:")).length, m.open.size);
	}), 150);
});
