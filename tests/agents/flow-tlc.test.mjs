// @area agents @speed nightly
// brook 12-13 (docs/agents.md, Checks): "TLA+ generated per workflow from the config, run by TLC in the nightly: Termination,
// NoOrphans, EndsStay; a twin spec with timers off must FAIL, so CI shows the timeouts do the work."
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JAR, JAVA, checkWorkflow, runTlc } from "../../scripts/tlc.mjs";
import { generateTla } from "../../plugins/agents/tla.ts";
import workflows from "../../workflows.config.ts";

const skip = !existsSync(JAVA) || !existsSync(JAR) ? `needs ${JAVA} and ${JAR}` : false;

test("TLC: every workflow's Spec passes; its twin without timers fails Termination", { skip }, async () => {
	const out = mkdtempSync(join(tmpdir(), "phi-tla-"));
	for (const [name, wf] of Object.entries(workflows)) {
		const r = await checkWorkflow(name, wf, out);
		assert.ok(r.pass.ok, `${name}: Spec should pass\n${r.pass.out.slice(-3000)}`);
		assert.equal(r.twin.violated, "Termination", `${name}: the twin without timers should fail Termination\n${r.twin.out.slice(-3000)}`);
	}
});

test("TLC catches a broken engine rule: failing a run without stopping its running sessions breaks NoOrphans", { skip }, () => {
	const wf = structuredClone(workflows.build); delete wf.defaults.catch; // errors past retry fail the run
	const s = generateTla("build", wf), dir = mkdtempSync(join(tmpdir(), "phi-tla-bug-"));
	const bug = s.tla.replace(`THEN phase' = "_failed" /\\ st' = None`, `THEN phase' = "_failed" /\\ UNCHANGED st`);
	assert.notEqual(bug, s.tla);
	writeFileSync(join(dir, `${s.module}.tla`), bug); writeFileSync(join(dir, "bug.cfg"), s.cfg);
	assert.equal(runTlc(dir, s.module, "bug.cfg").violated, "NoOrphans");
});
