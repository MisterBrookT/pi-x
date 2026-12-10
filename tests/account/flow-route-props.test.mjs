// @area models @speed commit
// @passes-on-base invariant check of the routing decision (48c2406d, 65a2b5d8, 3052a67c); no behaviour change
// brook 2026-12-10 (invariants report #13): "chosen account is never limited, follows auto_order, next_on_limit moves
// once". Properties over route-decide.ts decide(), a pure function, with random accounts, usage, failures, seats and spec:
//  R1 the chosen account and every account in its try list is of the chosen provider, usable, has quota left (left !== 0)
//     and has no live failure for that model; the list has no repeats and starts with the chosen account;
//  R2 Auto follows auto_order: no earlier provider had an account this session could take;
//  R3 a session keeps its working account while it can (keep_while_working); when that account hits a limit it moves to
//     another account (next_on_limit) or stays out (no next_on_limit);
//  R4 a picked model keeps its provider unless switch_when_locked_out, and then only when that provider has no account.
import test from "node:test";
import assert from "node:assert/strict";
import { check, fc } from "../helpers/props.mjs";
import { decide, live } from "../../plugins/account/route-decide.ts";

const NOW = 1_000_000_000, MODELS = { claude: "phi-anthropic/claude-opus-5-5", codex: "phi-codex/gpt-6" };
const ids = ["a1", "a2", "a3", "b1", "b2"];
const acct = fc.record({ family: fc.constantFrom("claude", "codex"), usable: fc.boolean(), left: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }), readAt: fc.option(fc.integer({ min: NOW - 3e6, max: NOW }), { nil: undefined }) });
const ev = fc.record({ account: fc.constantFrom(...ids), family: fc.constantFrom("claude", "codex"), kind: fc.constantFrom("limit", "auth"), scope: fc.constantFrom("model", "account"), at: fc.integer({ min: NOW - 3e6, max: NOW }), dt: fc.integer({ min: -2e6, max: 2e6 }) });
const seat = fc.record({ session: fc.constantFrom("me", "p", "x", "y"), account: fc.constantFrom(...ids), family: fc.constantFrom("claude", "codex"), age: fc.integer({ min: 0, max: 4e6 }) });
const spec = fc.record({
	provider: fc.record({ auto_order: fc.constantFrom(["claude", "codex"], ["codex", "claude"], ["claude"]), switch_when_locked_out: fc.boolean() }),
	account: fc.record({ keep_while_working: fc.boolean(), spread_new_session: fc.boolean(), spread_new_subagent: fc.boolean(), next_on_limit: fc.boolean(), skip_below_percent: fc.integer({ min: 0, max: 30 }) }),
});
const world = fc.record({ accts: fc.array(acct, { minLength: ids.length, maxLength: ids.length }), events: fc.array(ev, { maxLength: 6 }), seats: fc.array(seat, { maxLength: 6 }), spec, lock: fc.option(fc.constantFrom("claude", "codex"), { nil: undefined }), child: fc.boolean() });

function setup(w) {
	const accounts = w.accts.map((a, i) => ({ id: ids[i], ...a }));
	const events = w.events.map(e => ({ v: 1, at: e.at, account: e.account, model: MODELS[e.family], kind: e.kind, scope: e.scope, until: e.at + e.dt }));
	const seats = w.seats.map(s => ({ session: s.session, account: s.account, family: s.family, at: NOW - s.age }));
	const models = w.spec.provider.auto_order.map(f => ({ model: MODELS[f], family: f }));
	const ask = { ...(w.lock ? { locked: { model: MODELS[w.lock], family: w.lock } } : {}), ...(w.child ? { parent: "p" } : {}) };
	return { accounts, events, seats, models, ask };
}
/** Accounts the session may use for this provider's model now, ignoring seats. */
function eligible(s, f) {
	const failed = live(s.events, s.accounts, NOW);
	return s.accounts.filter(a => a.family === f && a.usable && a.left !== 0 && !failed.some(e => e.account === a.id && (e.scope === "account" || e.model === MODELS[f]))).map(a => a.id);
}
const mySeat = (s, f) => s.seats.filter(x => x.session === "me" && x.family === f).sort((x, y) => y.at - x.at)[0]?.account;
/** Could this provider serve the session at all (R3: a session out on its account without next_on_limit cannot)? */
const open = (s, w, f) => { const e = eligible(s, f), mine = mySeat(s, f); if (!e.length) return false; return !(mine && w.spec.account.keep_while_working && !w.spec.account.next_on_limit && !e.includes(mine)); };

test("routing: R1-R4 over random accounts, usage, failures, seats and spec", () => {
	check(fc.property(world, w => {
		const s = setup(w), d = decide(s.models, s.accounts, s.events, NOW, s.seats, "me", w.spec, s.ask);
		const order = w.lock && !w.spec.provider.switch_when_locked_out ? [w.lock] : [...(w.lock ? [w.lock] : []), ...w.spec.provider.auto_order.filter(f => f !== w.lock)];
		const firstOpen = order.find(f => open(s, w, f));
		if (!d) { assert.equal(firstOpen, undefined, `R2/R4: ${firstOpen} could serve, nothing chosen`); return; }
		// R1
		const e = eligible(s, d.family);
		assert.equal(d.model, MODELS[d.family]);
		assert.equal(d.accounts[0], d.account);
		assert.equal(new Set(d.accounts).size, d.accounts.length, "R1 no repeats");
		for (const id of d.accounts) assert.ok(e.includes(id), `R1 ${id} is limited, out or another provider`);
		// R2 + R4
		assert.equal(d.family, firstOpen, "R2/R4 provider order");
		// R3
		const mine = mySeat(s, d.family);
		if (mine && w.spec.account.keep_while_working && e.includes(mine)) assert.equal(d.account, mine, "R3 keeps its working account");
		if (mine && !e.includes(mine)) assert.notEqual(d.account, mine);
	}), 1000);
});
