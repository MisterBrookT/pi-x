// @area agents @speed commit
// A command checks the result independently of the model. Fixed decisions survive each round.
// The engine gap: no state ran code. Fix: a `run` state kind (an argv from the workflow file, no shell, JSON stdout = result).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { decide, replay } from "../../plugins/agents/engine.ts";
import { goalParts, render } from "../../plugins/agents/values.ts";
import { lintWorkflow } from "../../plugins/agents/lint.ts";
import { generateTla } from "../../plugins/agents/tla.ts";
import { createRunner } from "../../plugins/agents/runner.ts";
import workflows from "./fixtures/workflows.mjs";
import agents from "./fixtures/roles.mjs";

const panel = workflows.panel;
const LENSES = ["Method", "Data", "Reuse"];
const GOAL = "Paper: ~/work/doc/main.tex. Build: make doc. Pages: body <= 8, ends before Limitations|References. Venue: V. Fixed: main judge is Hydrogen; keep the mid-tier rows. Aim: Best Paper";

function drive(workflow, goal) {
	const log = [], effects = [];
	let state, now = 0;
	const step = (input) => { const d = decide(state, { now: ++now, ...input }); log.push(...d.events); effects.push(...d.effects); state = d.state; assert.deepEqual(replay(log), state); return d; };
	step({ type: "start", id: "p1", name: "x", workflow, goal });
	const live = () => state.slots.filter(x => x.status === "running").map(x => x.token);
	const eff = t => effects.find(e => e.token === t && (e.type === "start_session" || e.type === "run_command"));
	return { step, live, eff, effects, get s() { return state; } };
}

const checkWf = () => ({
	goalFields: ["Pages"],
	start: "check",
	states: {
		check: { run: ["node", "check.mjs", "{{goal.Pages}}"], result: { ok: "boolean" }, timeout: "1m", retry: 0, catch: "failed",
			choose: [{ if: "ok", go: "done" }, { else: "fix", maxRounds: 2 }] },
		fix: { agent: "worker", next: "check", timeout: "1h", idle: "10m", catch: "failed" },
		done: { end: "done" }, failed: { end: "failed" },
	},
});

test("a workflow chooses its named fields without splitting ordinary prose or changing other workflows", () => {
	const goal = "Dataset: sample. Paper: example. Split: dev";
	const wf = checkWf();
	wf.goalFields = ["Dataset", "Split"];
	wf.states.check.run = ["check", "{{goal.Dataset}}", "{{goal.Split}}", "{{goal.Paper}}"];
	const r = drive(wf, goal);
	assert.deepEqual(r.eff(r.live()[0]).argv, ["check", "sample. Paper: example", "dev", ""]);
	assert.deepEqual(goalParts(goal), {});
});

test("goal parts: named, optional; an old plain goal has none and still renders", () => {
	const p = goalParts(GOAL, panel.goalFields);
	assert.equal(p.Paper, "~/work/doc/main.tex"); assert.equal(p.Build, "make doc");
	assert.equal(p.Pages, "body <= 8, ends before Limitations|References"); assert.equal(p.Fixed, "main judge is Hydrogen; keep the mid-tier rows");
	assert.deepEqual(goalParts("Paper ~/work/doc (main.tex), aim for the best"), {});
	assert.equal(render("[{{goal.Fixed}}]", { goal: "plain goal", results: {} }), "[]");
});

test("run state: argv rendered one template per argument, JSON result branches; error goes to catch; lint and TLA know it", () => {
	const wf = checkWf();
	assert.deepEqual(lintWorkflow(wf, agents), []);
	const r = drive(wf, "Pages: body <= 8; rm -rf / `x`");
	const c = r.eff(r.live()[0]);
	assert.equal(c.type, "run_command");
	assert.deepEqual(c.argv, ["node", "check.mjs", "body <= 8; rm -rf / `x`"], "goal text is one argument, never shell");
	assert.equal(c.timeout, 60_000);
	r.step({ type: "finish", token: r.live()[0], result: { ok: false, why: "p9" } });
	assert.equal(r.s.at, "fix");
	r.step({ type: "finish", token: r.live()[0], result: {} });
	assert.equal(r.s.at, "check");
	r.step({ type: "error", token: r.live()[0], error: "failed" });
	assert.equal(r.s.status, "failed", "a failing command is caught like an agent error");
	assert.equal(r.effects.filter(e => e.type === "start_session").length, 1, "a run state starts no session");
	const t = drive(wf, "g"); t.step({ type: "tick", now: 1e9 }); assert.equal(t.s.status, "failed", "timeout");
	assert.match(lintWorkflow({ ...wf, states: { ...wf.states, check: { ...wf.states.check, run: [] } } }, agents).join(), /non-empty argv/);
	assert.match(lintWorkflow({ ...wf, states: { ...wf.states, check: { ...wf.states.check, catch: undefined } } }, agents).join(), /not handled/);
	assert.match(generateTla("c", wf).tla, /s = "check" -> "run"/);
});

test("runner: the command runs in the run's cwd without a shell; exit != 0 -> failed, bad JSON -> bad_result, JSON -> result", async (t) => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "phi-runstate-"))), cwd = join(dir, "repo");
	execFileSync("mkdir", ["-p", cwd]);
	writeFileSync(join(cwd, "check.mjs"), `const a = process.argv[2]; if (a === "boom") process.exit(3); if (a === "junk") console.log("not json"); else console.log(JSON.stringify({ ok: a === "fine", arg: a, cwd: process.cwd() }));`);
	const wf = { start: "check", states: { check: { run: ["node", "check.mjs", "{{goal}}"], timeout: "1m", retry: 0, catch: "failed", next: "done" }, done: { end: "done" }, failed: { end: "failed" } } };
	const ctx = { publish() {}, note() {}, notify() {}, liveSessions: () => [], queue() {} };
	const runner = createRunner({ ctx, sessions: { start: async () => {}, stop: async () => {}, list: async () => new Set() }, load: async () => ({ agents, workflows: { c: wf } }), dir: join(dir, "runs"), watchMs: 1e6 });
	t.after(() => runner.close());
	const end = async id => { for (let i = 0; i < 200 && runner.get(id).status === "running"; i++) await new Promise(r => setTimeout(r, 20)); return runner.get(id); };
	const go = async goal => end((await runner.start({ workflow: "c", goal, cwd })).body.id);
	const ok = await go("fine; echo $HOME");
	assert.equal(ok.status, "done"); assert.equal(ok.results.check.arg, "fine; echo $HOME"); assert.equal(ok.results.check.cwd, cwd);
	const boom = await go("boom"); assert.equal(boom.status, "failed");
	const junk = await go("junk"); assert.equal(junk.status, "failed");
	const log = readFileSync(join(dir, "runs", `${junk.id}.jsonl`), "utf8");
	assert.match(log, /"error":"bad_result"/); assert.match(log, /stdout is not JSON/);
});

function toImprove(r) {
	r.step({ type: "finish", token: r.live()[0], result: { lenses: LENSES } });
	while (r.s.at === "review" || r.s.at === "debate") for (const t of r.live()) r.step({ type: "finish", token: t, result: { report: "r", fatal: [], major: ["m"], blocking: ["b"], dropped: [], revised: "" } });
	r.step({ type: "finish", token: r.live()[0], result: { ok: false, verdict: "no", blockers: ["too long"], plan: "cut to 8 pages" } });
	assert.equal(r.s.at, "improve");
}

test("panel: an improve that claims success but the check measures a miss goes back to the editor with the real numbers", () => {
	assert.deepEqual(lintWorkflow(panel, agents), []);
	const r = drive(panel, GOAL);
	toImprove(r);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "cut; body ends on p8", changed: ["main.tex"], verified: "body ends p8", commit: "c79bdae" } });
	assert.equal(r.s.at, "check");
	const c = r.eff(r.live()[0]);
	assert.equal(c.type, "run_command");
	assert.deepEqual(c.argv.slice(2), ["--target", "~/work/doc/main.tex", "--build", "make doc", "--limit", "body <= 8, ends before Limitations|References"]);
	r.step({ type: "finish", token: r.live()[0], result: { ok: false, checked: true, why: "body ends on p9, over the limit of 8 (Limitations starts on p9)" } });
	assert.equal(r.s.at, "improve", "the miss goes back to the editor");
	assert.match(r.eff(r.live()[0]).prompt, /body ends on p9, over the limit of 8 \(Limitations starts on p9\)/);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "really cut", changed: ["main.tex"], verified: "v", commit: "d1" } });
	r.step({ type: "finish", token: r.live()[0], result: { ok: true, checked: true, why: "body ends on p8 (limit 8)" } });
	assert.equal(r.s.at, "review");
	assert.match(r.eff(r.live()[0]).prompt, /body ends on p8 \(limit 8\)/, "reviewers see the measured numbers");
});

test("panel: an old goal (no parts) still runs: the check gets empty arguments", () => {
	const r = drive(panel, "Paper ~/work/doc (main.tex), aim for the best");
	toImprove(r);
	assert.doesNotMatch(r.eff(r.live()[0]).prompt, /\{\{/);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "s", changed: [], verified: "v" } });
	assert.deepEqual(r.eff(r.live()[0]).argv.slice(2), ["--target", "", "--build", "", "--limit", ""]);
	r.step({ type: "finish", token: r.live()[0], result: { ok: true, checked: false, why: "the goal has no Pages: part" } });
	assert.equal(r.s.at, "review");
});

test("panel: the Fixed list reaches the chair, reviewers, debaters and editor; the chair checks the commit", () => {
	const r = drive(panel, GOAL), fixed = /Fixed \(owner decisions nobody in this panel may change; empty = none\): main judge is Hydrogen; keep the mid-tier rows/;
	const seen = {};
	const see = () => { for (const t of r.live()) { const e = r.eff(t); (seen[r.s.at] ??= []).push(e.prompt); } };
	see(); r.step({ type: "finish", token: r.live()[0], result: { lenses: LENSES } });
	while (r.s.at === "review" || r.s.at === "debate") { see(); for (const t of r.live()) r.step({ type: "finish", token: t, result: { report: "r", fatal: [], major: [], blocking: [], dropped: [], revised: "" } }); }
	see(); r.step({ type: "finish", token: r.live()[0], result: { ok: false, verdict: "no", blockers: ["b"], plan: "p" } });
	see(); r.step({ type: "finish", token: r.live()[0], result: { summary: "s", changed: [], verified: "v", commit: "abc123" } });
	r.step({ type: "finish", token: r.live()[0], result: { ok: true, why: "fine" } });
	while (r.s.at === "review" || r.s.at === "debate") for (const t of r.live()) r.step({ type: "finish", token: t, result: { report: "r", fatal: [], major: [], blocking: [], dropped: [], revised: "" } });
	see();
	for (const st of ["aspects", "review", "debate", "chair", "improve"]) for (const p of seen[st]) assert.match(p, fixed, st);
	assert.match(seen.review[0], /never count it as fatal or major/);
	assert.match(seen.improve[0], /Do not touch a Fixed decision/);
	assert.match(seen.chair[1], /git show abc123/); assert.match(seen.chair[1], /ok is false and the first blocker is to revert/);
});

// brook 12-20 (tools): any capitalized "Word: " after a sentence started a new part, so "Note: ..." in Fixed prose split it.
test("only known part names start a goal part; 'Note:' in prose stays in its part", () => {
	const p = goalParts("Paper: p/main.tex. Fixed: main judge is Hydrogen. Note: keep the mid-tier rows. Aim: Best Paper. Caveat: no new runs.", panel.goalFields);
	assert.deepEqual(Object.keys(p).sort(), ["Aim", "Fixed", "Paper"]);
	assert.equal(p.Fixed, "main judge is Hydrogen. Note: keep the mid-tier rows");
	assert.equal(p.Aim, "Best Paper. Caveat: no new runs");
});
