// @area account @speed commit
// Milestone 5 (2026-12-25): pix's providers get pi-* names, and old sessions and data under phi-* keep working. Stored names are never
// rewritten, so every read maps both names to the current one.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bothNames, currentKey, currentProvider, PROVIDERS, sameProvider } from "../../plugins/shared/provider-ids.ts";
import { resolveModel } from "../../plugins/shared/models.ts";
import { entryFor, resolveEntry } from "../../plugins/shared/role-models.ts";

test("both names of each provider map to its current name; other ids stay as they are", () => {
	for (const p of Object.values(PROVIDERS)) {
		for (const name of [p.current, p.other]) { assert.equal(currentProvider(name), p.current); assert.deepEqual(bothNames(name), [p.current, p.other]); }
		assert.equal(currentKey(`${p.other}/m-1`), `${p.current}/m-1`);
	}
	assert.equal(currentProvider("anthropic"), "anthropic"); assert.deepEqual(bothNames("openai"), ["openai"]); assert.equal(currentKey("x/y/z"), "x/y/z");
	assert.ok(sameProvider("pi-codex", "phi-codex")); assert.ok(!sameProvider("pi-codex", "phi-anthropic"));
});

test("new data gets pi-anthropic and pi-auto (Codex still phi-codex), and what was saved under phi-* is still known", () => {
	assert.deepEqual(Object.values(PROVIDERS).map(p => [p.current, p.other]), [["pi-anthropic", "phi-anthropic"], ["phi-codex", "pi-codex"], ["pi-auto", "phi-auto"]]);
	assert.equal(currentKey("phi-anthropic/claude-opus-5-5"), "pi-anthropic/claude-opus-5-5");
});

test("a role or family written under one name finds models listed under the other", () => {
	const catalog = [{ provider: "pi-anthropic", id: "claude-opus-5-5" }, { provider: "pi-anthropic", id: "claude-opus-5-1" }];
	assert.equal(resolveModel({ provider: "phi-anthropic", family: "opus", version: "newest" }, catalog), "phi-anthropic/claude-opus-5-5");
	assert.deepEqual(resolveEntry({ provider: "phi-anthropic", id: "opus" }, catalog), { provider: "phi-anthropic", id: "claude-opus-5-5" });
	assert.deepEqual(entryFor([{ provider: "phi-anthropic", id: "opus" }], { provider: "pi-anthropic", id: "claude-opus-5-5" }), { provider: "phi-anthropic", id: "opus" });
});

test("a limit recorded under the old name holds for the new one", async t => {
	const home = mkdtempSync(join(tmpdir(), "pid-route-")), was = process.env.PHI_HOME; process.env.PHI_HOME = home;
	t.after(() => { if (was === undefined) delete process.env.PHI_HOME; else process.env.PHI_HOME = was; });
	const { record, readEvents } = await import("../../plugins/account/route-log.ts");
	record(home, "phi-codex/gpt-6-sol", "a", { kind: "limit", scope: "model" });
	assert.deepEqual(readEvents(home).map(e => e.model), [`${PROVIDERS.codex.current}/gpt-6-sol`]);
});
