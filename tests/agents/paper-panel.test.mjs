// @area agents @speed commit
// brook 12-20: "Define a reusable `paper-panel` workflow: multiple reviewers critique a paper from orthogonal lenses, debate
// each other, an Area Chair judges against the Best-Paper bar, an editor improves, loop. This is a real end-to-end test of
// the workflow abstraction. Don't work around gaps or friction in the DSL or runner. Fix real engine/config gaps cleanly."
// Gaps found and fixed: a fan-out's results in a prompt were one JSON blob (escaped newlines, no item names); running out
// of rounds could only end the run `partial`, never go to an ask (`outOfRounds`).
import test from "node:test";
import assert from "node:assert/strict";
import { decide, replay } from "../../plugins/agents/engine.ts";
import { render } from "../../plugins/agents/values.ts";
import { lintWorkflow, lintRoleTools } from "../../plugins/agents/lint.ts";
import { generateTla } from "../../plugins/agents/tla.ts";
import { promptText } from "../../plugins/agents/config.ts";
import workflows from "../../workflows.config.ts";
import agents from "../../agents.config.ts";

const H = 3.6e6;
const panel = workflows["paper-panel"];
const LENSES = ["Methodology & Novelty", "Experiments, Statistics & Fairness", "Reproducibility & Limitations"];

function run(workflow, goal = "Paper: ~/papers/finreport (main.tex)") {
	const log = [], effects = [];
	let state, now = 0;
	const step = (input) => { const d = decide(state, { now: ++now, ...input }); log.push(...d.events); effects.push(...d.effects); state = d.state; assert.deepEqual(replay(log), state); return d; };
	step({ type: "start", id: "p1", name: "paper-panel", workflow, goal });
	const live = () => state.slots.filter(x => x.status === "running").map(x => x.token);
	const starts = () => effects.filter(e => e.type === "start_session");
	const startOf = (t) => starts().find(e => e.token === t);
	const finishAll = (f) => { for (const t of live()) step({ type: "finish", token: t, result: f(startOf(t)) }); };
	return { step, live, starts, startOf, finishAll, effects, get s() { return state; } };
}

test("render: arrays, objects and a fan-out's results are readable text, each result under its item", () => {
	const r = { goal: "g", results: { aspects: { lenses: ["A", "B"] }, review: [{ score: 3, notes: "line 1\nline 2", fatal: ["no baseline"] }, null], chair: { ok: false, blockers: ["x"] } }, items: { review: ["A", "B"] }, last: "chair" };
	assert.equal(render("{{aspects.lenses}}", r), "- A\n- B");
	const all = render("{{review}}", r);
	assert.match(all, /^### A\nscore: 3\nnotes:\nline 1\nline 2\nfatal:\n- no baseline\n\n### B\n\(failed\)$/);
	assert.doesNotMatch(all, /\\n|\[object Object\]/);
	assert.equal(render("{{chair}}", r), "ok: false\nblockers:\n- x");
	assert.equal(render("{{goal}} {{item}}", r, { lens: "A" }), "g lens: A");
});

test("outOfRounds: a spent round limit goes to the named state instead of ending partial; lint and TLA know the edge", () => {
	const wf = structuredClone(workflows.build);
	wf.states.review.choose[1].outOfRounds = "stuck";
	assert.deepEqual(lintWorkflow(wf, agents), []);
	const r = run(wf, "make x");
	r.step({ type: "finish", token: r.live()[0], result: { tasks: ["a"] } });
	for (let i = 0; i < 3; i++) { r.step({ type: "finish", token: r.live()[0], result: { summary: "x" } }); r.step({ type: "finish", token: r.live()[0], result: { ok: false, redo: ["a"], notes: "" } }); }
	assert.equal(r.s.status, "running"); assert.equal(r.s.at, "stuck");
	assert.equal(r.effects.at(-1).type, "ask_brook");
	wf.states.review.choose[1].outOfRounds = "nowhere";
	assert.match(lintWorkflow(wf, agents).join("\n"), /unknown state "nowhere"/);
	const tla = generateTla("build", { ...wf, states: { ...wf.states, review: { ...wf.states.review, choose: [wf.states.review.choose[0], { ...wf.states.review.choose[1], outOfRounds: "stuck" }] } } }).tla;
	assert.match(tla, /Out\(e\) == CASE e = "e\d+" -> "stuck"/);
});

test("paper-panel: aspects -> 3 reviews -> 3 debates (each sees all 3 reviews) -> chair no -> improve -> review ... -> chair ok -> done", () => {
	assert.deepEqual(lintWorkflow(panel, agents), []);
	const r = run(panel);
	assert.equal(r.s.at, "aspects"); assert.equal(r.startOf(r.live()[0]).role, "paper-chair");
	assert.match(r.startOf(r.live()[0]).prompt, /~\/papers\/finreport/);
	r.step({ type: "finish", token: r.live()[0], result: { lenses: LENSES } });
	for (let round = 1; round <= 2; round++) {
		assert.equal(r.s.at, "review"); assert.equal(r.s.slots.length, 3, `round ${round}: one reviewer per lens, fresh`);
		assert.ok(r.s.slots.every(x => x.status !== "ok"), "no result kept from the last round");
		while (r.s.at === "review") r.finishAll(s => ({ scores: "3/5", fatal: [`${s.item} flaw r${round}`], major: [], report: `${s.item} report\nround ${round}` }));
		assert.equal(r.s.at, "debate");
		while (r.s.at === "debate") {
			for (const t of r.live()) {
				const p = r.startOf(t).prompt, s = r.startOf(t);
				assert.equal(s.role, "paper-reviewer");
				for (const l of LENSES) { assert.ok(p.includes(`### ${l}\n`), `debate prompt names ${l}`); assert.ok(p.includes(`${l} report\nround ${round}`), `debate sees ${l}'s round ${round} review`); }
				assert.doesNotMatch(p, /round \d+\\n|\[object Object\]/);
			}
			r.finishAll(s => ({ blocking: [`${s.item} still blocks`], dropped: [], revised: "" }));
		}
		assert.equal(r.s.at, "chair");
		const chair = r.startOf(r.live()[0]);
		assert.equal(chair.role, "paper-chair"); assert.match(chair.prompt, /still blocks/);
		r.step({ type: "finish", token: r.live()[0], result: round === 1 ? { ok: false, verdict: "not yet", blockers: ["no baseline"], plan: "add baseline" } : { ok: true, verdict: "nominate", blockers: [], plan: "" } });
		if (round === 1) {
			assert.equal(r.s.at, "improve");
			const ed = r.startOf(r.live()[0]);
			assert.equal(ed.role, "paper-editor"); assert.match(ed.prompt, /add baseline/); assert.match(ed.prompt, /- no baseline/);
			r.step({ type: "finish", token: r.live()[0], result: { summary: "added baseline", changed: ["main.tex"], verified: "latexmk ok" } });
			assert.equal(r.s.at, "pages"); r.step({ type: "finish", token: r.live()[0], result: { ok: true, checked: false } });
			assert.match(r.startOf(r.live()[0]).prompt, /added baseline/, "round 2 reviewers see what changed");
		}
	}
	assert.equal(r.s.status, "done");
});

test("paper-panel: the chair never satisfied -> after 3 review rounds the run asks brook (stuck), not a silent partial", () => {
	const r = run(panel);
	r.step({ type: "finish", token: r.live()[0], result: { lenses: LENSES } });
	let rounds = 0;
	while (r.s.at !== "stuck") {
		assert.ok(rounds++ < 5, "bounded");
		while (r.s.at === "review" || r.s.at === "debate") r.finishAll(() => ({ report: "r", fatal: [], major: ["m"], blocking: ["b"], dropped: [], revised: "" }));
		r.step({ type: "finish", token: r.live()[0], result: { ok: false, verdict: "no", blockers: ["b"], plan: "p" } });
		if (r.s.at === "improve") { r.step({ type: "finish", token: r.live()[0], result: { summary: "s", changed: [], verified: "v" } }); r.step({ type: "finish", token: r.live()[0], result: { ok: true } }); }
	}
	assert.equal(rounds, 3);
	const ask = r.effects.at(-1);
	assert.equal(ask.type, "ask_brook"); assert.match(ask.question, /finreport/);
	r.step({ type: "answer", token: ask.token, option: "stop" });
	assert.equal(r.s.status, "partial"); assert.deepEqual(r.live(), []);
	const t = run(panel); // an error past its retry lands in stuck too; its ask times out to partial
	for (let i = 0; i < 2; i++) t.step({ type: "error", token: t.live()[0], error: "failed" });
	assert.equal(t.s.at, "stuck"); t.step({ type: "tick", now: 1e3 * H }); assert.equal(t.s.status, "partial");
});

test("paper roles: reviewer and chair cannot edit; the editor edits in place (no worktree), so the next review reads its edits", () => {
	for (const n of ["paper-reviewer", "paper-chair"]) { assert.ok(!agents[n].tools.includes("edit") && !agents[n].tools.includes("write"), n); assert.ok(agents[n].tools.includes("finish")); }
	assert.ok(agents["paper-editor"].tools.includes("edit")); assert.ok(!agents["paper-editor"].worktree);
	assert.deepEqual(lintRoleTools(agents, n => promptText(agents[n])), []);
});
