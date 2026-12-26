// @area core @speed pr
// @passes-on-base it guards fixed bugs, now with phi's own extensions in the session: it fails with a8a9c3f (#89) taken out.
// Not #130: with phi loaded it stays green without that fix; flow-nothing-lost-props catches it
// tools 2026-12-26: "Running #131 with phi's real extensions was the right check. Make that a lasting test." Real sessions load both.
// A PR runs 25 random orders; the nightly, which sets a new seed, 200.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
process.env.PHI_REMOTE_AUTOSTART = "0"; // no hub
const { nothingLost } = await import("../helpers/nothing-lost.mjs");
const phi = dirname(dirname(dirname(realpathSync(new URL("../../plugins/remote/index.ts", import.meta.url)))));

test("with phi's extensions, any order of turns, messages, jobs, Esc, reload and restart: each message and each assigned session is there once", { timeout: 600_000 }, async t => {
	const theirs = JSON.parse(readFileSync(join(phi, "package.json"), "utf8")).pi.extensions.length;
	assert.equal(await nothingLost(t, { runs: process.env.PHI_FC_SEED ? 200 : 25, extensionPath: phi }), 3 + theirs, "phi's extensions ran beside ours");
});
