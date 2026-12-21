// Neutral workflows for the agents tests (the real ones live in the Pi agent dir, not in this repo). Roles: ./roles.mjs.
// `build`: research, fan-out workers, a review loop. `panel`: fan-out review and debate, a judge, an editor loop, a `run`
// state, and an ask when the rounds run out. `quick`: one worker, retry 1, then fail.
const CHECK = "check.mjs";
const FIXED = "Fixed (owner decisions nobody in this panel may change; empty = none): {{goal.Fixed}}";

export default {
	build: {
		description: "Research splits the goal into tasks, 2 workers do them, a reviewer checks (up to 3 rounds)",
		start: "research",
		states: {
			research: {
				agent: "researcher", result: { tasks: "string[]" }, next: "work",
				prompt: "{{goal}}\n\nSplit this into independent tasks, one worker each. finish with { tasks }.",
			},
			work: {
				fanout: { agent: "worker", over: "research.tasks", maxConcurrency: 2, tolerate: 0 },
				result: { summary: "string", pr: "number?" },
				prompt: "Goal: {{goal}}\n\nYour task: {{item}}\n\nfinish with { summary, pr }.",
				next: "review",
			},
			review: {
				agent: "reviewer",
				result: { ok: "boolean", redo: "string[]", notes: "string" },
				prompt: "Goal: {{goal}}\n\nTasks: {{research.tasks}}\n\nWork done: {{work}}\n\nReview it. finish with { ok, redo: tasks to redo, notes }.",
				choose: [{ if: "ok", go: "done" }, { else: "work", only: "redo", maxRounds: 3 }],
			},
			stuck: {
				ask: "The build run for \"{{goal}}\" hit an error it could not retry past. Try again from research, or stop?",
				options: { again: { go: "research", maxRounds: 2 }, stop: "failed" },
				timeout: "1d", catch: "failed",
			},
			done: { end: "done" },
			failed: { end: "failed" },
		},
		defaults: { timeout: "2h", idle: "20m", retry: 1, catch: "stuck" }, // catch: any error past its retry goes to brook
	},
	// Reviewers critique from orthogonal lenses, debate, a judge decides, an editor improves in place; up to 3 rounds, then an ask.
	// The goal has named parts, each optional (declared in goalFields). After each improve a `run` state
	// (`check`) judges the result from real numbers; a miss goes back to the editor. Fixed reaches every prompt.
	panel: {
		goalFields: ["Paper", "Build", "Pages", "Venue", "Fixed", "Aim"],
		description: "Reviewers critique work from 3-4 lenses, debate, a judge decides, an editor improves it (up to 3 rounds)",
		start: "aspects",
		states: {
			aspects: {
				agent: "judge", result: { lenses: "string[]" }, next: "review", timeout: "30m",
				prompt: `{{goal}}\n\n${FIXED}\n\nRead the work and split its review into 3-4 orthogonal lenses. Tailor them to it. finish with { lenses }.`,
			},
			review: {
				fanout: { agent: "critic", over: "aspects.lenses", maxConcurrency: 4, tolerate: 1 },
				result: { report: "string", fatal: "string[]", major: "string[]" },
				prompt: `{{goal}}\n\n${FIXED}\nA Fixed decision is not a flaw: never count it as fatal or major.\n\nYour lens: {{item}}\n\nLast editor round (empty on round 1):\n{{improve}}\n\nMeasured check (empty on round 1):\n{{check}}\n\nReview the work as it is now through your lens only, against the quality bar. finish with { report: scores and evidence (file:line, table, figure), fatal: flaws that block acceptance, major: big gaps }.`,
				next: "debate",
			},
			debate: {
				fanout: { agent: "critic", over: "aspects.lenses", maxConcurrency: 4, tolerate: 1 },
				result: { blocking: "string[]", dropped: "string[]", revised: "string" },
				prompt: `{{goal}}\n\n${FIXED}\n\nYour lens: {{item}}\n\nEvery reviewer's report, yours under your lens:\n\n{{review}}\n\nDebate them. Challenge peers' over-harsh points and their misses; defend or revise your own fatal flaws with evidence. finish with { blocking: what truly blocks acceptance, dropped: points you now reject and why, revised: your updated view }.`,
				next: "chair",
			},
			chair: {
				agent: "judge",
				result: { ok: "boolean", verdict: "string", blockers: "string[]", plan: "string" },
				prompt: `{{goal}}\n\n${FIXED}\nA reviewer point that asks to change a Fixed decision is void. Check the editor's last commit (git show {{improve.commit}}): if it changed a Fixed decision, ok is false and the first blocker is to revert that change.\n\nLast editor round (empty on round 1):\n{{improve}}\n\nMeasured check (real numbers; trust these, not the editor's text):\n{{check}}\n\nReviews:\n\n{{review}}\n\nDebate:\n\n{{debate}}\n\nAdjudicate as judge against the quality bar. ok only when no Fatal or Major blocker remains. finish with { ok, verdict, blockers, plan: the concrete changes for the editor, most important first; never one that changes a Fixed decision }.`,
				choose: [{ if: "ok", go: "done" }, { else: "improve", maxRounds: 3, outOfRounds: "stuck" }],
			},
			improve: {
				agent: "editor",
				result: { summary: "string", changed: "string[]", verified: "string", commit: "string?" },
				prompt: `{{goal}}\n\n${FIXED}\nDo not touch a Fixed decision, even if a blocker or the plan asks for it; say so in your summary instead.\n\nJudge verdict: {{chair.verdict}}\n\nBlockers:\n{{chair.blockers}}\n\nPlan:\n{{chair.plan}}\n\nMeasured check of your last edit (real numbers; empty before your first edit):\n{{check.why}}\n\nFix the blockers in the repo. finish with { summary, changed: files, verified: how you checked the build, commit: the commit hash }.`,
				next: "check", timeout: "4h",
			},
			// A deterministic check, never a model's number. Its result { ok, why, ... } goes on to review, or back to the editor.
			check: {
				run: ["node", CHECK, "--target", "{{goal.Paper}}", "--build", "{{goal.Build}}", "--limit", "{{goal.Pages}}"],
				result: { ok: "boolean", why: "string?" }, timeout: "15m",
				choose: [{ if: "ok", go: "review" }, { else: "improve", maxRounds: 3, outOfRounds: "stuck" }],
			},
			stuck: {
				ask: "panel for \"{{goal}}\" stopped: {{chair.verdict}} (or an error it could not retry past). Run one more review round, or stop here?",
				options: { again: { go: "review", maxRounds: 2 }, stop: "stopped" },
				timeout: "2d", catch: "stopped",
			},
			done: { end: "done" },
			stopped: { end: "partial" },
		},
		defaults: { timeout: "1h", idle: "20m", retry: 1, catch: "stuck" },
	},
	quick: {
		description: "one worker",
		start: "do",
		states: { do: { agent: "worker", result: { summary: "string" }, next: "done" }, done: { end: "done" }, failed: { end: "failed" } },
		defaults: { timeout: "1h", idle: "1h", retry: 1, catch: "failed" },
	},
};
