// @area account @speed commit
// tools 2026-12-26: 4u starts a bare Pi without phi's store. Each good Codex answer there wrote an empty accounts-health.json into Pi's folder.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const { markAlive, markDead, outcomes } = await import("../../plugins/account/accounts.ts");
const file = join(process.env.PI_CODING_AGENT_DIR, "extensions/account/state/accounts-health.json");

test("plain Pi: a good answer writes nothing; a dead mark is written and then cleared", () => {
	assert.equal(markAlive("local"), false); assert.equal(existsSync(file), false, "no empty file");
	markDead({ id: "local", label: "Codex CLI", provider: "codex", dir: process.env.HOME });
	assert.equal(outcomes().local.reason, "dead");
	assert.equal(markAlive("local"), true); assert.equal(outcomes().local.reason, "ok");
	const saved = readFileSync(file, "utf8"); assert.equal(markAlive("local"), false); assert.equal(readFileSync(file, "utf8"), saved, "alive already: not written again");
});
