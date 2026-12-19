// @area agents @speed commit
// brook 12-13 (docs/agents.md, Checks): "config lint, a plain test that runs on every workflow in workflows.config.ts: every
// role exists, every state reaches an end, every back-edge has maxRounds, every agent state has timeouts and handles every
// error, no unreachable state."
import test from "node:test";
import assert from "node:assert/strict";
import { lintWorkflow, lintWorkflows } from "../../plugins/agents/lint.ts";
import agents from "../../agents.config.ts";
import workflows from "../../workflows.config.ts";

test("every workflow in workflows.config.ts is clean", () => {
	assert.ok(Object.keys(workflows).length > 0);
	assert.deepEqual(lintWorkflows(workflows, agents), []);
});

const base = () => structuredClone(workflows.build);
const problems = (f) => { const wf = base(); f(wf); return lintWorkflow(wf, agents).join("\n"); };

test("each rule catches its mistake", () => {
	assert.match(problems(wf => { wf.states.review.agent = "critic"; }), /role "critic" is not in agents.config.ts/);
	assert.match(problems(wf => { delete wf.states.review.choose[1].maxRounds; }), /edge review->work: on a loop with no maxRounds/);
	assert.match(problems(wf => { delete wf.defaults.timeout; }), /state research: no timeout/);
	assert.match(problems(wf => { delete wf.defaults.idle; }), /state work: no idle timeout/);
	assert.match(problems(wf => { delete wf.defaults.catch; }), /errors timeout, idle, crashed, failed, bad_result are not handled/);
	assert.match(problems(wf => { wf.states.orphan = { end: "done" }; }), /state orphan: unreachable/);
	assert.match(problems(wf => { wf.states.review.choose = [{ if: "ok", go: "spin" }, { else: "work", maxRounds: 2 }]; wf.states.spin = { choose: [{ if: "x", go: "spin2" }, { else: "spin2" }] }; wf.states.spin2 = { choose: [{ else: "spin", maxRounds: 2 }] }; }), /state done: unreachable/);
	assert.match(problems(wf => { wf.states.loop = { choose: [{ else: "loop2" }] }; wf.states.loop2 = { choose: [{ else: "loop" }] }; wf.states.review.choose[0].go = "loop"; }), /state loop: never reaches an end[\s\S]*on a loop with no maxRounds/);
	assert.match(problems(wf => { wf.states.review.choose = [{ if: "ok", go: "done" }]; }), /choose must end with an else/);
	assert.match(problems(wf => { wf.states.research.next = "nowhere"; }), /unknown state "nowhere"/);
	assert.match(problems(wf => { wf.states.review.choose[1].only = "redo"; wf.states.review.choose[1].else = "research"; }), /only "redo" targets a state that is not a fanout/);
	assert.match(problems(wf => { delete wf.states.stuck.timeout; }), /ask needs a timeout/);
	assert.match(problems(wf => { wf.start = "nope"; }), /start "nope" is not a state/);
});

// brook 12-19 (desk on Neon: "The harness has no tool named session"): desk.md says `session assign`, but desk's tools
// left session and check out, so setActiveTools filtered them away. Every role's prompt and allowlist must agree.
import { lintRoleTools } from "../../plugins/agents/lint.ts";
import { promptText } from "../../plugins/agents/config.ts";

test("each role's prompt only names tools its allowlist keeps; desk has session and check", () => {
	assert.deepEqual(lintRoleTools(agents, name => promptText(agents[name])), []);
	for (const t of ["session", "check", "chat"]) assert.ok(agents.desk.tools.includes(t), `desk lacks ${t}`);
	assert.match(lintRoleTools({ desk: { tools: ["chat"] } }, () => "hand work with `session assign`; replies in `chat`").join("\n"), /role desk: its prompt says `session`/);
});
