// @area agents @speed commit
// brook 12-20 (FinBench Round 2, paper-panel-20261219-175859-2111): "The page check trusted the editor's text: it
// said the body ends on p8, but its own commit c79bdae had Limitations on p9. Add a real check after each improve ... A
// model-reported number must never be the check." and "The editor reversed an owner decision the goal didn't ask about ...
// Add a `Fixed:` part of the goal: owner decisions the panel must not change."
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
import { bodyEnd, judge, parsePages } from "../../scripts/paper-pages.mjs";
import workflows from "../../workflows.config.ts";
import agents from "../../agents.config.ts";

const panel = workflows["paper-panel"];
const LENSES = ["Methodology", "Experiments", "Reproducibility"];
const GOAL = "Paper: ~/papers/fin/main.tex. Build: latexmk -pdf main.tex. Pages: body <= 8, ends before Limitations|References. Venue: NeurIPS D&B. Fixed: main judge is Hydrogen; keep the mid-tier rows. Aim: Best Paper";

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
	start: "check",
	states: {
		check: { run: ["node", "check.mjs", "{{goal.Pages}}"], result: { ok: "boolean" }, timeout: "1m", retry: 0, catch: "failed",
			choose: [{ if: "ok", go: "done" }, { else: "fix", maxRounds: 2 }] },
		fix: { agent: "worker", next: "check", timeout: "1h", idle: "10m", catch: "failed" },
		done: { end: "done" }, failed: { end: "failed" },
	},
});

test("goal parts: named, optional; an old plain goal has none and still renders", () => {
	const p = goalParts(GOAL);
	assert.equal(p.Paper, "~/papers/fin/main.tex"); assert.equal(p.Build, "latexmk -pdf main.tex");
	assert.equal(p.Pages, "body <= 8, ends before Limitations|References"); assert.equal(p.Fixed, "main judge is Hydrogen; keep the mid-tier rows");
	assert.deepEqual(goalParts("Paper ~/papers/finreport (main.tex), NeurIPS, aim for best paper"), {});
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

test("paper-pages: finds the page where the body ends from per-page text, on markers from the goal", () => {
	assert.deepEqual(parsePages("body <= 8, ends before Limitations|References"), { limit: 8, markers: ["Limitations", "References"] });
	const page = (n, extra = "") => `Body text page ${n}\nmore words here.\n${extra}`;
	const nine = [1, 2, 3, 4, 5, 6, 7, 8].map(n => page(n)).concat("results continue\nLimitations\nWe only test...\nReferences\n[1] x");
	const r = judge(nine, "body <= 8, ends before Limitations|References");
	assert.equal(r.ok, false); assert.equal(r.bodyEnd, 9); assert.equal(r.marker, "Limitations"); assert.match(r.why, /p9, over the limit of 8/);
	const top = [...nine.slice(0, 8), "7 Limitations\nWe only test"];
	assert.equal(bodyEnd(top, ["Limitations"]).bodyEnd, 8, "a heading at the top of p9 means the body ended on p8");
	assert.equal(judge(top, "body <= 8, ends before Limitations").ok, true);
	assert.equal(bodyEnd(["We discuss limitations of prior work at length in this sentence which is long", "References"], ["Limitations", "References"]).markerPage, 2, "a word in prose is no heading");
});

test("paper-pages: a real PDF, built per page", { skip: (() => { try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return false; } catch { return "needs pdftotext"; } })() }, () => {
	// No LaTeX needed: a tiny hand-written 3-page PDF.
	const dir = mkdtempSync(join(tmpdir(), "phi-pages-")), pdf = join(dir, "p.pdf");
	const pages = ["Intro", "Method", "Limitations"];
	const objs = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`];
	pages.forEach((t, i) => { const s = `BT /F1 24 Tf 72 700 Td (${t}) Tj 0 -30 Td (text) Tj ET`; objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + pages.length * 2} 0 R >> >> >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); });
	objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
	let out = "%PDF-1.4\n"; const off = [];
	objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length;
	out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
	writeFileSync(pdf, out);
	const res = JSON.parse(execFileSync(process.execPath, [new URL("../../scripts/paper-pages.mjs", import.meta.url).pathname, "--pdf", pdf, "--pages", "body <= 1, ends before Limitations"], { encoding: "utf8" }));
	assert.equal(res.ok, false); assert.equal(res.bodyEnd, 2); assert.equal(res.pages, 3);
	const old = JSON.parse(execFileSync(process.execPath, [new URL("../../scripts/paper-pages.mjs", import.meta.url).pathname, "--paper", "x"], { encoding: "utf8" }));
	assert.deepEqual(old, { ok: true, checked: false, why: "the goal has no Pages: part" }, "an old goal: nothing to check");
});

function toImprove(r) {
	r.step({ type: "finish", token: r.live()[0], result: { lenses: LENSES } });
	while (r.s.at === "review" || r.s.at === "debate") for (const t of r.live()) r.step({ type: "finish", token: t, result: { report: "r", fatal: [], major: ["m"], blocking: ["b"], dropped: [], revised: "" } });
	r.step({ type: "finish", token: r.live()[0], result: { ok: false, verdict: "no", blockers: ["too long"], plan: "cut to 8 pages" } });
	assert.equal(r.s.at, "improve");
}

test("paper-panel: an improve that claims p8 but builds to p9 goes back to the editor with the real page", () => {
	assert.deepEqual(lintWorkflow(panel, agents), []);
	const r = drive(panel, GOAL);
	toImprove(r);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "cut; body ends on p8", changed: ["main.tex"], verified: "body ends p8", commit: "c79bdae" } });
	assert.equal(r.s.at, "pages");
	const c = r.eff(r.live()[0]);
	assert.equal(c.type, "run_command");
	assert.deepEqual(c.argv.slice(2), ["--paper", "~/papers/fin/main.tex", "--build", "latexmk -pdf main.tex", "--pages", "body <= 8, ends before Limitations|References"]);
	const real = judge([...Array(8)].map(() => "body").concat("results end here\nLimitations\nx"), "body <= 8, ends before Limitations|References");
	r.step({ type: "finish", token: r.live()[0], result: real });
	assert.equal(r.s.at, "improve", "the miss goes back to the editor");
	assert.match(r.eff(r.live()[0]).prompt, /body ends on p9, over the limit of 8 \(Limitations starts on p9\)/);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "really cut", changed: ["main.tex"], verified: "v", commit: "d1" } });
	r.step({ type: "finish", token: r.live()[0], result: { ok: true, checked: true, bodyEnd: 8, limit: 8, why: "body ends on p8 (limit 8)" } });
	assert.equal(r.s.at, "review");
	assert.match(r.eff(r.live()[0]).prompt, /body ends on p8 \(limit 8\)/, "reviewers see the measured numbers");
});

test("paper-panel: an old goal (no parts) still runs: the page check passes as unchecked", () => {
	const r = drive(panel, "Paper ~/papers/finreport (main.tex), aim for best paper");
	toImprove(r);
	assert.doesNotMatch(r.eff(r.live()[0]).prompt, /\{\{/);
	r.step({ type: "finish", token: r.live()[0], result: { summary: "s", changed: [], verified: "v" } });
	assert.deepEqual(r.eff(r.live()[0]).argv.slice(2), ["--paper", "", "--build", "", "--pages", ""]);
	r.step({ type: "finish", token: r.live()[0], result: { ok: true, checked: false, why: "the goal has no Pages: part" } });
	assert.equal(r.s.at, "review");
});

test("paper-panel: the Fixed list reaches the chair, reviewers, debaters and editor; the chair checks the commit", () => {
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
	const p = goalParts("Paper: p/main.tex. Fixed: main judge is Hydrogen. Note: keep the mid-tier rows. Aim: Best Paper. Caveat: no new runs.");
	assert.deepEqual(Object.keys(p).sort(), ["Aim", "Fixed", "Paper"]);
	assert.equal(p.Fixed, "main judge is Hydrogen. Note: keep the mid-tier rows");
	assert.equal(p.Aim, "Best Paper. Caveat: no new runs");
});
