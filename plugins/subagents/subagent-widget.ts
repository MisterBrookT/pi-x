/**
 * The subagent lines above the input, drawn by Phi (phi arch step 3b, brook 11-10: "MOVE ... the one-line widget, the phone
 * subagent rows and the quiet re-attached line into plugins/subagents"). pi-subagents 0.87 keeps its own widget off
 * (config asyncWidget: false); Phi reads the runs' status.json files on its `subagent:jobs-changed` event.
 *
 * brook 11-09: "drop the Async agents header row; each running subagent is one line: name, what it's doing, time used, model".
 * The same rows go to the phone through the screen store (shared/screen-parts.ts).
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { wordCut } from "../shared/strip-render.ts";
import { isAuto } from "../shared/auto-model.ts";
import { MODEL_NOTE } from "../shared/session-role.ts";
import { capWidth, workLine } from "../shared/strip-render.ts";
import { animateSubagentWidget } from "../shared/subagent-spinner.ts";
import { shownRow, stepStatus, subagentCheckAt, taskWords, type SubagentRow } from "../shared/subagent-line.ts";
export { taskWords };

/** @public used by tests via jiti */
export const WIDGET_KEY = "subagent-async";
const PROMPT_REDACTED = "[prompt redacted]";

type Step = { agent?: string; label?: string; description?: string; sessionName?: string; task?: string; status?: string; runId?: string; model?: string; requestedModel?: string; sessionFile?: string; startedAt?: number };
export interface Job { asyncId: string; sessionFile?: string; asyncDir?: string; status: string; mode?: string; agents?: string[]; description?: string; startedAt?: number; updatedAt?: number; steps?: Step[] }
type Theme = { fg: (color: string, text: string) => string; bold: (text: string) => string };

/** claude-opus-5-5 -> "opus 5.5"; claude-sonnet-5 -> "sonnet 5"; gpt-6.1-sol stays (brook 11-09: the model with its version). */
export function shortModelName(model?: string): string {
	if (!model) return "";
	const id = model.slice(model.lastIndexOf("/") + 1).replace(/:\w+$/, "");
	const family = id.match(/\b(opus|sonnet|haiku|fable)(?:-(\d+(?:-\d{1,2})?))?(?=$|-)/i);
	if (family) return family[2] ? `${family[1]!.toLowerCase()} ${family[2].replace("-", ".")}` : family[1]!.toLowerCase();
	const gpt = id.match(/^(gpt-[\d.]+(?:-[a-z]+)?)/i);
	return gpt ? gpt[1]!.toLowerCase() : id;
}

/** The task in the parent's own words (brook 11-09: never "[prompt redacted]" or "task-1"): a real label, else the session name. */

type WidgetRow = { agent: string; task: string; startedAt?: number; model?: string; /** launched on Auto */ auto?: boolean; job: Job; runId: string; /** the row's own status (core/subagent-line.ts stepStatus) */ status: string };

/** Launched on Auto: `model` is then the one that answered last. */
export const autoStep = (s?: { requestedModel?: string }) => isAuto(s?.requestedModel?.replace(/:\w+$/, ""));
/** The newest move a child wrote in its session file (account/chain.ts). Only what was added since the last look is read. */
const moves = new Map<string, { at: number; rest: string; to?: string }>();
function movedTo(file: string | undefined): string | undefined {
	if (!file) return undefined;
	const seen = moves.get(file) ?? { at: 0, rest: "" };
	try {
		const size = statSync(file).size;
		if (size > seen.at) {
			const fd = openSync(file, "r"), b = Buffer.alloc(size - seen.at);
			try { readSync(fd, b, 0, b.length, seen.at); } finally { closeSync(fd); }
			// latin1 keeps bytes apart at the cut; the lines looked for are plain ASCII.
			const lines = (seen.rest + b.toString("latin1")).split("\n");
			seen.at = size; seen.rest = lines.pop()!;
			const last = lines.findLast(l => l.includes(`"customType":"${MODEL_NOTE}"`));
			if (last) seen.to = (JSON.parse(last) as { data?: { to?: string } }).data?.to ?? seen.to;
			moves.set(file, seen);
		}
	} catch { /* not written yet */ }
	return seen.to;
}
/** pi-subagents names the model that answered last; after a move the next one is already at work. */
export const inUse = (steps: Step[]): Step[] => steps.map(s => { const to = autoStep(s) && s.status === "running" ? movedTo(s.sessionFile) : undefined; return to ? { ...s, model: to } : s; });
const live = (s?: string) => s === "running" || s === "queued" || s === "pending";

/** One row per running subagent: a workflow shows each child with its own task and model, never "×2 task-1". */
export function widgetRows(jobs: Job[]): WidgetRow[] {
	const byId = new Map(jobs.map(j => [j.asyncId, j]));
	const modelOf = (j?: Job) => (j?.steps?.find(s => s.status === "running") ?? j?.steps?.[0])?.model;
	const children = new Set<string>();
	for (const job of jobs) if (job.mode === "workflow") for (const s of job.steps ?? []) if (s.runId) children.add(s.runId);
	// A reload stops a workflow's wrapper and a new wrapper takes over the same children: each child is drawn once,
	// by the live wrapper, else the newest (seen live 11-13: one running worker drew four rows).
	const owner = new Map<string, Job>();
	const better = (a: Job, b?: Job) => !b || (live(a.status) !== live(b.status) ? live(a.status) : (a.startedAt ?? 0) >= (b.startedAt ?? 0));
	for (const job of jobs) if (job.mode === "workflow") for (const st of job.steps ?? []) if (st.runId && better(job, owner.get(st.runId))) owner.set(st.runId, job);
	const rows: WidgetRow[] = [];
	for (const job of jobs) {
		if (children.has(job.asyncId)) continue;
		if (job.mode === "workflow") {
			const steps = (job.steps ?? []).filter(st => !st.runId || owner.get(st.runId) === job);
			if (!steps.length && job.steps?.length) continue;
			const running = steps.filter(s => live(stepStatus(s, byId, job)));
			for (const s of running.length ? running : steps.slice(0, 1)) {
				const child = s.runId ? byId.get(s.runId) : undefined;
				const cs = child?.steps?.[0];
				rows.push({ agent: s.agent ?? "agent", task: taskWords({ ...cs, ...s, label: s.label ?? cs?.label }) || taskWords(cs), startedAt: s.startedAt ?? child?.startedAt ?? job.startedAt, model: (autoStep(cs) ? modelOf(child) : undefined) ?? s.model ?? modelOf(child), auto: autoStep(s) || autoStep(cs), job: child ?? job, runId: job.asyncId, status: stepStatus(s, byId, job) });
			}
			continue;
		}
		const step = job.steps?.find(s => s.status === "running") ?? job.steps?.[0];
		rows.push({ agent: step?.agent ?? job.agents?.[0] ?? "agent", task: taskWords(step, job.description), startedAt: job.startedAt, model: step?.model, auto: autoStep(step), job, runId: job.asyncId, status: job.status });
	}
	return rows;
}

/** The widget lines: one per subagent, no header; extra rows fold into one "+N more" line.
 * brook 2026-11-22: too wide, the task words go first (cut at a word, no "…"); the agent, time and model always stay. */
export function widgetLines(jobs: Job[], theme: Theme, width: number, now = Date.now(), max = 6): string[] {
	const rows = phoneRows(jobs, now);
	const shown = rows.slice(0, rows.length > max ? max - 1 : max).map(row => {
		const [agent, ...rest] = row.line!.split("  ");
		const task = row.task && rest[0] === row.task ? row.task.replace(/\s*…$/, "") : undefined;
		const tail = task === undefined ? rest : rest.slice(1);
		const g = row.glyph!, color = g === "✓" ? "success" : g === "✗" ? "error" : g === "■" ? "dim" : "accent";
		const fixed = visibleWidth(`${g} ${agent}${tail.map(p => `  ${p}`).join("")}`) + (task ? 2 : 0);
		const t = task ? wordCut(task, width - fixed) : "";
		const parts = [theme.bold(agent!), ...(t ? [t] : []), ...tail.map(p => theme.fg("dim", p))];
		const line = `${theme.fg(color, g)} ${parts.join("  ")}`;
		return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "");
	});
	if (rows.length > shown.length) shown.push(theme.fg("dim", `+${rows.length - shown.length} more`));
	return shown;
}

/** The rows every screen draws: data plus the final `line`, `glyph` and `stale`, built once here (brook 11-17 step 5:
 * "the hub sends the text once and both screens draw it"). The Mac lines above and the phone draw these as given. */
const toPhoneRow = (r: WidgetRow, now: number): SubagentRow => {
	const next = subagentCheckAt(r.runId);
	const row: SubagentRow = { agent: r.agent, task: r.task, startedAt: r.startedAt, model: r.auto && !isAuto(r.model) ? `auto: ${shortModelName(r.model)}` : shortModelName(r.model), running: live(r.status), ...(live(r.status) || r.status === "complete" || r.status === "completed" ? {} : { state: r.status }), endedAt: r.job.updatedAt, runId: r.runId, ...(next ? { nextCheckAt: next } : {}) };
	return shownRow(row, now);
};
export function phoneRows(jobs: Job[], now = Date.now()): SubagentRow[] {
	return widgetRows(jobs).map(r => toPhoneRow(r, now));
}

type WidgetCtx = { hasUI?: boolean; mode?: string; ui: { setWidget: (key: string, content: unknown) => void } };

type Drawn = { jobs: Job[]; mounted: number; disposed: boolean };
const drawn = new WeakMap<object, Drawn>();
/** A new session or /reload clears Pi's widgets while ctx may stay the same object: draw fresh. */
export const forgetWidget = (ctx: object) => { drawn.delete(ctx); };
/** Is Phi's line really mounted in Pi right now? Pi disposes a widget it removes, so this follows Pi, not Phi's cache. @public */
export const uiShowsLine = (ctx: object): boolean => !!drawn.get(ctx) && !drawn.get(ctx)!.disposed;

/** Draw the lines (TUI) and publish the phone rows. No jobs clears both. */
export function renderWidget(ctx: WidgetCtx, jobs: Job[], publishRows?: (key: "subagents", rows: SubagentRow[] | undefined) => void, strip?: { stripValue(id: string): string; stripWidth(id: string): number }): void {
	const publish = (drawnOnMac?: boolean) => publishRows?.("subagents", jobs.length ? phoneRows(jobs).map(r => drawnOnMac === undefined ? r : { ...r, drawn: drawnOnMac }) : undefined);
	if (!ctx.hasUI || ctx.mode === "rpc") return publish();
	const shown = drawn.get(ctx);
	if (!jobs.length) { drawn.delete(ctx); ctx.ui.setWidget(WIDGET_KEY, undefined); return publish(); }
	// brook 11-10 ("spinner not smooth", "jitter"): register the line once; the 1 s tick only swaps the data and the 80 ms repaint draws it.
	// brook 11-11 (ghost helpers): pi-subagents shares the "subagent-async" key and clears it (setWidget undefined) on every
	// jobs change, steer, compaction and tool_result while its own widget is off. Pi disposes our line then; redraw it.
	if (shown && !shown.disposed) { shown.jobs = jobs; return publish(true); }
	const state: Drawn = { jobs, mounted: 0, disposed: false };
	drawn.set(ctx, state);
	ctx.ui.setWidget(WIDGET_KEY, animateSubagentWidget(((_tui: unknown, theme: Theme) => {
		state.mounted++;
		let gone = false;
		// brook 2026-11-22 (/strip): "each" draws a line per worker here; "one line" and "off" leave it to the work line.
		return { render: (width: number) => (strip?.stripValue("subagents") ?? "each") !== "each" ? [] : widgetLines(state.jobs, theme, Math.min(width, strip?.stripWidth("subagents") ?? width)), invalidate() {}, dispose() { if (!gone) { gone = true; state.mounted--; if (!state.mounted) state.disposed = true; } } };
	}) as never));
	publish(!state.disposed);
}

/** Truth for a run: queued/running status and, once it has one, a runner pid that is still alive. */
function pidAlive(pid: unknown): boolean {
	if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) return true; // not started yet: trust the status
	try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

export const runsDir = () => process.env.PHI_SUBAGENT_RUNS_DIR ?? join(tmpdir(), `pi-subagents-uid-${userInfo().uid}`, "async-subagent-runs");

/** The one live-run list: the session's queued/running runs whose runner pid is alive, from pi-subagents' active-run index
 * and status.json files (the truth on disk, not tracker events). The line, the phone rows and the doctor all read this. */
export function sessionJobs(sessionId: string | undefined, dir = runsDir()): Job[] {
	let ids: string[];
	try { ids = readdirSync(join(dir, ".active-runs")); } catch { return []; }
	const jobs: Job[] = [];
	for (const id of ids) {
		let s: any;
		try { s = JSON.parse(readFileSync(join(dir, id, "status.json"), "utf8")); } catch { continue; }
		if (!live(s?.state) || (sessionId && s.sessionId !== sessionId) || !pidAlive(s.pid)) continue;
		const steps: Step[] = Array.isArray(s.steps) ? inUse(s.steps) : [];
		jobs.push({ asyncId: s.runId ?? id, sessionFile: s.sessionId, asyncDir: join(dir, id), status: s.state, mode: s.mode, agents: steps.map(x => x.agent!).filter(Boolean), startedAt: s.startedAt, updatedAt: s.lastUpdate, steps });
	}
	return jobs.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}

/**
 * brook 11-09: a reload stops only the workflow wrapper; its children keep running or are done. That is not a failure:
 * one quiet line, "re-attached: 1 running, 1 done". Undefined when a child really failed (the red ✗ stays) or on a real stop.
 */
type NotifyDetails = { status?: string; workflowRunId?: string; resultPreview?: string; resumeNotice?: string; childOutputs?: { status?: string }[]; childRuns?: { status?: string }[]; runs?: NotifyDetails[] };
export function reattachedLine(details: NotifyDetails | undefined): string | undefined {
	// 0.87 groups notices: every run in it must be a reload-stopped wrapper that was auto-resumed (or relaunched).
	if (details?.runs?.length) {
		const ok = details.runs.every(r => r.status === "stopped" && r.workflowRunId && /^(Auto-resumed|Relaunched|Resumed) as /.test(r.resumeNotice ?? ""));
		return ok ? "re-attached" : undefined;
	}
	if (!details || details.status !== "stopped" || !details.workflowRunId) return undefined;
	if (/^(Auto-resumed|Relaunched|Resumed) as /.test(details.resumeNotice ?? "")) return "re-attached";
	if (!/replaced or reloaded|keep running/i.test(details.resultPreview ?? "")) return undefined;
	const kids = details.childOutputs?.length ? details.childOutputs : details.childRuns ?? [];
	if (kids.some(c => c.status === "failed")) return undefined;
	const done = kids.filter(c => c.status === "completed" || c.status === "complete").length;
	const running = kids.length - done;
	return `re-attached: ${[running ? `${running} running` : "", done ? `${done} done` : ""].filter(Boolean).join(", ") || "nothing left to run"}`;
}

// The /strip preview draws the work line (and "each" lines) with this code and sample workers (brook 2026-11-22).
export function previewSubagents(width: number, theme: Theme, now: number, mode: string, limit: number): string[] {
	const sample: Job[] = [
		{ asyncId: "p1", status: "running", mode: "single", startedAt: now - 9 * 60_000, steps: [{ agent: "worker", label: "Tonight's main goal for the strip", status: "running", model: "anthropic/claude-opus-5-5" }] },
		{ asyncId: "p2", status: "running", mode: "single", startedAt: now - 2 * 60_000, steps: [{ agent: "scout", label: "mlkit queue status", status: "running", model: "openai/gpt-6.1-sol" }] },
	];
	const w = capWidth(width, limit);
	const work = workLine(mode === "one line" ? phoneRows(sample, now) : [], "1 background job running", w, now, false);
	return [...(work ? [work] : []), ...(mode === "each" ? widgetLines(sample, theme, w, now).map(l => l.replace(/^\S /, "")) : [])];
}
