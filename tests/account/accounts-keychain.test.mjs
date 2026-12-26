// @area models @speed commit @mac
// @passes-on-base the macOS-only test only moved into its own @mac file (phi 2026-12-26); no behaviour changed
// 2026-12-25: scripts/accounts.mjs reads each Claude login from the macOS keychain. One that does not answer is unknown, never signed out.
import test from "node:test";
import assert from "node:assert/strict";
import { login, scratch } from "./accounts-scratch.mjs";

test("keychain: an ended login is signed out; no answer or an error is unknown; the reads run at the same time", t => {
	const s = scratch(t);
	s.save([s.claude("live", login()), s.claude("ended", login({ refreshTokenExpiresAt: 1000 })), s.claude("broken", "broken"), s.claude("slow1", "slow"), s.claude("slow2", "slow"), s.claude("slow3", "slow")]);
	const r = s.run("list"), by = Object.fromEntries(r.body.accounts.map(a => [a.id, a]));
	assert.equal(r.code, 0, r.stderr);
	assert.equal(by.ended.state, "signedOut"); assert.ok(by.ended.signIn);
	for (const id of ["live", "broken", "slow1", "slow2", "slow3"]) { assert.equal(by[id].state, "unknown", id); assert.equal(by[id].signIn, undefined, `${id}: no false Sign in`); }
	assert.equal(s.started().filter(l => l.startsWith("security ")).length, 6, "one read per account");
	assert.ok(r.ms < 8_500, `three 3 s limits one after another take over 9 s; took ${r.ms} ms`);
});
