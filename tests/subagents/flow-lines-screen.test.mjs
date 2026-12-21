// @area job/subagents @speed pr @deploy
// brook 11-10: "these shit the style also should add tested? we should alleviate such drift."
// The helper lines as brook sees them on a real Pi screen: one line per helper, a spinning dot, the task words,
// and the same after /reload (tonight they turned into one "3 agents running" row).
// brook 11-17 ("Each worker have their checking time ... All check happened in once?"): no row carries its own "check HH:MM".
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startRecordedPi, until } from "../helpers/tui-recorder.mjs";
// brook 2026-11-22 (/strip): these rules describe the full strip; lean (the default) folds it to one line each.
import { applyStripPreset } from "../../plugins/shared/strip-registry.ts";

const SPIN = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/;

test("helper lines on screen: one line each, spinning, with task, no per-row check; still so after /reload", { timeout: 90_000 }, async (t) => {
	const runs = mkdtempSync(join(tmpdir(), "phi-lines-")); mkdirSync(join(runs, ".active-runs"));
	process.env.PHI_SUBAGENT_RUNS_DIR = runs;
	const r = await startRecordedPi();
	t.after(async () => { await r.stop(); delete process.env.PHI_SUBAGENT_RUNS_DIR; });
	await until(() => r.probe.ctx && r.writes.length > 0, 10_000, "first paint");
	// The host binds the scratch session's storage on startup. Set the preset after that bind.
	applyStripPreset("full", false);
	const sid = r.probe.ctx.sessionManager.getSessionFile() ?? r.probe.ctx.sessionManager.getSessionId();
	const put = (id, task) => { mkdirSync(join(runs, id)); writeFileSync(join(runs, id, "status.json"), JSON.stringify({ runId: id, sessionId: sid, mode: "single", state: "running", startedAt: Date.now() - 5000, steps: [{ agent: "worker", sessionName: `worker: ${task}`, status: "running", model: "phi-anthropic/claude-opus-5-5" }] })); writeFileSync(join(runs, ".active-runs", id), ""); };
	put("run-a", "split the remote folder"); put("run-b", "fix the doctor check");
	r.probe.pi.events.emit("subagent:jobs-changed", {});

	const lines = () => r.screen.screen().filter(l => SPIN.test(l));
	const looksRight = async (when) => {
		await until(() => lines().length === 2, 10_000, `${when}: two helper lines`);
		const shown = lines();
		assert.ok(shown.some(l => /split the remote folder/.test(l)) && shown.some(l => /fix the doctor check/.test(l)), `${when}: task words: ${shown.join(" | ")}`);
		assert.ok(!r.screen.screen().some(l => /\d+ agents running/.test(l) && !SPIN.test(l)) || shown.length === 2, `${when}: lines, not only a count row`);
		assert.ok(lines().every(l => !/check \d\d:\d\d/.test(l)), `${when}: no per-row check (${lines().join(" | ")})`);
		const a = lines()[0].match(SPIN)[0];
		await until(() => lines()[0]?.match(SPIN)?.[0] !== a, 2_000, `${when}: the dot spins`);
	};
	await looksRight("fresh");
	const oldCtx = r.probe.ctx;
	await r.runtime.session.reload();
	await until(() => r.probe.ctx !== oldCtx, 10_000, "new session ctx after reload");
	await looksRight("after /reload");
});
