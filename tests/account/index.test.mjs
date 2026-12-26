// @area models @speed commit
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-11-20 ("the account-routing area below its floor ... fix at the root"): the plugin entry had no test.
// Rule: the account plugin is one Pi extension that wires both parts: model routing (the Auto model and its chain
// renderer) and per-turn usage (input, before_agent_start, turn_end).
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const AUTO = PROVIDERS.auto.current, OTHER_AUTO = PROVIDERS.auto.other;
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "account-index-"));
delete process.env.PI_SUBAGENT_PARENT_SESSION;
const { default: account } = await import("../../plugins/account/index.ts");

test("the account plugin registers the Auto model, the chain renderer and the usage hooks", () => {
	const on = new Set(), renderers = [], models = [];
	account({ on: n => on.add(n), events: { on() {} }, registerMessageRenderer: t => renderers.push(t), registerVirtualModel: m => models.push(`${m.provider}/${m.id}`) });
	assert.deepEqual(models, [`${AUTO}/auto`, `${OTHER_AUTO}/auto`]);
	assert.deepEqual(renderers, ["phi-model-chain"]);
	for (const n of ["input", "before_agent_start", "turn_end", "session_start", "model_select"]) assert.ok(on.has(n), n);
});
