// @area agents @speed commit
// brook 12-13 (docs/agents.md, Checks): the TLA+ spec is generated from workflows.config.ts (TLC itself runs in the nightly,
// tests/agents/flow-tlc.test.mjs). The generated parts follow the config: states, kinds, edges, round limits, retries.
import test from "node:test";
import assert from "node:assert/strict";
import { generateTla } from "../../plugins/agents/tla.ts";
import workflows from "../../workflows.config.ts";

test("build -> a spec whose states, edges, round limits and fairness come from the config", () => {
	const s = generateTla("build", workflows.build);
	assert.equal(s.module, "Workflow_build");
	assert.match(s.tla, /^-+ MODULE Workflow_build -+/);
	assert.match(s.tla, /States == \{"research", "work", "review", "stuck", "done", "failed"\}/);
	assert.match(s.tla, /s = "work" -> "fanout"/);
	assert.match(s.tla, /s = "work" -> 2\n/, "maxConcurrency 2");
	assert.match(s.tla, /Bounded == \{"e\d+", "e\d+"\}/, "two round-limited edges: review->work and stuck->research");
	assert.match(s.tla, /Spec {9}== Init \/\\ \[\]\[Next\]_vars \/\\ WF_vars\(Engine \\\/ Timers\)/);
	assert.match(s.cfg, /SPECIFICATION Spec\n/); assert.match(s.cfgNoTimers, /SPECIFICATION SpecNoTimers\n/);
	for (const c of [s.cfg, s.cfgNoTimers]) assert.match(c, /INVARIANTS TypeOK NoOrphans\nPROPERTIES Termination EndsStay/);
	assert.ok(s.tla.trim().endsWith("="), "module closes");
});
