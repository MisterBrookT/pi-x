// @area 4u @speed pr
// Loop and account changes are mirrored into the one event log (state/), from the real write paths.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.STATE_EVENTS = mkdtempSync(join(tmpdir(), "state-la-"));
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-home-"));
const { loops, accounts, read } = await import("../../state/index.ts");


test("account: usage readings; unknown left stays null", async () => {
	const { recordUsage } = await import("../../plugins/account/accounts.ts");
	recordUsage("acme-3", { left: 42, resetsAt: "2026-11-06T10:00:00Z" });
	recordUsage("acme-4", {});
	const a = accounts();
	assert.equal(a["acme-3"].left, 42);
	assert.equal(a["acme-4"].left, null);
});

test("no STATE_EVENTS under test: the real log is never written", async () => {
	const { execFileSync } = await import("node:child_process");
	const home = mkdtempSync(join(tmpdir(), "home-"));
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
		const { loopEvent } = await import(${JSON.stringify(new URL("../../plugins/foryou/proactive-store.ts", import.meta.url).href)});
		loopEvent({ id: "zz-test-never", status: "done" });
		const { existsSync } = await import("node:fs"); console.log(existsSync(process.env.HOME + "/.cache/mlkit/events/loop/zz-test-never.jsonl"));`], { encoding: "utf8", env: { ...process.env, STATE_EVENTS: "", HOME: home, NODE_TEST_CONTEXT: "child-v8" } });
	assert.equal(out.trim(), "false");
});
