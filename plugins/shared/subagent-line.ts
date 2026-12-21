// One subagent line, the same text on the Mac widget and the phone (brook 11-09: "the worker in the ipad not same on mac").
// Plain JS inside the body: the phone page embeds this function's source, so both sides run the very same code.
/** Braille frames pi-subagents renders for running work (tui/render.ts RUNNING_FRAMES). Here, import-free, so the phone page uses the very same. */
export const SUBAGENT_SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
/** Pi's own working indicator cadence (pi-tui loader DEFAULT_INTERVAL_MS). */
export const SUBAGENT_SPINNER_INTERVAL_MS = 80;
/** state: set on a finished row that did not end OK (failed, paused, stopped). */
export interface SubagentRow { state?: string; agent: string; task: string; startedAt?: number; model?: string; running?: boolean; endedAt?: number; idleMs?: number; nextCheckAt?: number; runId?: string; drawn?: boolean; line?: string; glyph?: string; stale?: boolean }
/* line/glyph/stale: the final text, built once on the Mac (subagent-widget.ts phoneRows); every screen draws them as given. */

/** "worker  split core.py  7m56s  opus 5.5": name, task words, time used, short model (already shortened).
 * A helper with no word for a while adds "active 3m ago"; over 120 s it reads stale (subagentStale). The tracker's quiet check is the one stuck rule (brook 11-10).
 * brook 11-17: no per-row "check 21:40". One shared check wakes the parent for every open wait at the earliest time,
 * so that one time is said once, in the header ("4 agents running, check 16:17"), on the Mac and the phone alike. */
const ageText = (mins: number) => mins >= 1440 ? Math.floor(mins / 1440) + "d ago" : mins >= 60 ? Math.floor(mins / 60) + "h ago" : mins >= 1 ? mins + "m ago" : "";
const elapsed = (secs: number | undefined) => secs === undefined ? "" : secs >= 60 ? Math.floor(secs / 60) + "m" + (secs % 60) + "s" : secs + "s";
function subagentLine(row: SubagentRow, now: number): string {
	const end = row.running === false && row.endedAt ? row.endedAt : now;
	const secs = row.startedAt !== undefined && row.startedAt !== null ? Math.floor(Math.max(0, end - row.startedAt) / 1000) : undefined;
	const used = elapsed(secs);
	const idle = row.idleMs ? Math.round(row.idleMs / 1000) : 0, ago = idle < 60 ? idle + "s" : idle < 3600 ? Math.round(idle / 60) + "m" : Math.round(idle / 3600) + "h";
	const note = row.idleMs && row.running !== false ? "active " + ago + " ago" : "";
	/* brook 11-13: a finished row that still shows reads its age, "done 19h ago" (under a minute: "done"). */
	const mins = row.running === false && row.endedAt ? Math.floor(Math.max(0, now - row.endedAt) / 60000) : 0;
	const age = ageText(mins);
	const done = row.running === false ? [row.state || "done", age].filter(Boolean).join(" ") : "";
	/* State and age come right after the task: the Mac line is cut at the pane width, and the end was lost (seen live 11-13). */
	return [row.agent, row.task, done, used, row.model, note].filter(Boolean).join("  ");
}
/** The row's leading glyph, the same on both sides (brook 11-17: "the spinner not the same"): a running row spins with
 * the Mac braille frames (frames[0] here; the 80 ms clock advances it), done ✓, failed ✗, paused/stopped ■. */
function subagentGlyph(row: SubagentRow): string {
	return row.running !== false ? "⠋" : !row.state ? "✓" : row.state === "failed" ? "✗" : "■";
}
/** Over 120 s without a word: the row reads as stale. */
function subagentStale(row: SubagentRow): boolean {
	return (row.idleMs || 0) > 120000;
}
/** The row as every screen draws it: its final line, glyph and stale flag, built once on the Mac (brook 11-17 step 5). */
export const shownRow = (row: SubagentRow, now: number): SubagentRow => ({ ...row, line: subagentLine(row, now), glyph: subagentGlyph(row), stale: subagentStale(row) });

/** The rows Phi last drew: plugins/subagents/subagent-widget.ts writes the store's subagents part. */
export const currentSubagentRows = (): SubagentRow[] => {
	const rows = (globalThis as { __phiScreen?: { subagents?: SubagentRow[] } }).__phiScreen?.subagents;
	return Array.isArray(rows) ? rows.slice(0, 12) : [];
};

/** Next quiet check per subagent run id, from the tracker (plugins/background). On globalThis: each plugin loads its own copy. */
const checks = (): Map<string, number> => ((globalThis as { __phiSubagentChecks?: Map<string, number> }).__phiSubagentChecks ??= new Map());
/** Emitted by plugins/background when a check time changes; plugins/subagents redraws. */
/** The helper lines emit this session's running runs here each tick (plugins/subagents -> plugins/background). */
export const SUBAGENT_JOBS_SEEN = "phi:subagent-jobs-seen";
export const SUBAGENT_CHECKS_CHANGED = "phi:subagent-checks-changed";
/** brook 11-18: one shared check for all waits, so every running subagent carries the same next check. */
export function publishSubagentChecks(items: { role: string; id: string }[], next?: number): void {
	const m = checks(); m.clear();
	if (next !== undefined) for (const x of items) if (x.role === "subagent") m.set(x.id, next);
}
export const subagentCheckAt = (runId: string): number | undefined => checks().get(runId);

type CountJob = { asyncId: string; mode?: string; status?: string; startedAt?: number; steps?: { runId?: string; status?: string }[] };
const liveStatus = (s?: string) => s === "running" || s === "queued" || s === "pending";
/** A workflow step's status: the child's own record when the runs dir has one (it is written by the child, so it is
 * newer than the wrapper's copy; a /reload can stop the wrapper while the child runs), else the step's, else the
 * wrapper's. The count and the rows both read it (brook 12-10, one-count property: they disagreed). */
export const stepStatus = (s: { runId?: string; status?: string }, byId: Map<string, { status?: string }>, job: { status?: string }): string =>
	(s.runId && byId.get(s.runId)?.status) || s.status || job.status || "";
/**
 * brook 11-14 ("2 agents running" over 4 worker rows): the number of running helpers is the running CHILDREN, the same
 * rows the helper lines draw (a parallel run of 3 is 3, not 1). One count for the status line, chat busy and the phone.
 * A child taken over by a newer wrapper after /reload counts once, like its row.
 */
export function runningAgents(jobs: readonly CountJob[]): number {
	const children = new Set<string>(), owner = new Map<string, CountJob>(), byId = new Map(jobs.map(j => [j.asyncId, j]));
	const better = (a: CountJob, b?: CountJob) => !b || (liveStatus(a.status) !== liveStatus(b.status) ? liveStatus(a.status) : (a.startedAt ?? 0) >= (b.startedAt ?? 0));
	for (const j of jobs) if (j.mode === "workflow") for (const s of j.steps ?? []) if (s.runId) { children.add(s.runId); if (better(j, owner.get(s.runId))) owner.set(s.runId, j); }
	let n = 0;
	for (const j of jobs) {
		if (children.has(j.asyncId)) continue;
		if (j.mode === "workflow") n += (j.steps ?? []).filter(s => (!s.runId || owner.get(s.runId) === j) && liveStatus(stepStatus(s, byId, j))).length;
		else if (liveStatus(j.status)) n++;
	}
	return n;
}

/** A run's task in a few words, for helper rows and check lines (shared by subagents and background). */
const PROMPT_REDACTED = "[prompt redacted]";
type TaskStep = { agent?: string; label?: string; description?: string; sessionName?: string; task?: string };
export function taskWords(step: TaskStep | undefined, fallback = ""): string {
	// A bare agent name ("worker") is not a task: a resumed workflow step names only the agent (brook 11-10).
	const real = (v?: string) => v && v.trim() && v.trim() !== PROMPT_REDACTED && !/^task-\d+$/i.test(v.trim()) && v.trim() !== step?.agent ? v : undefined;
	let raw = [step?.label, step?.description, step?.task, step?.sessionName, fallback].find(real) ?? "";
	raw = raw.replace(/\s+/g, " ").trim().replace(/\s*(\.\.\.|…)$/, "");
	if (step?.agent && raw.toLowerCase().startsWith(`${step.agent.toLowerCase()}: `)) raw = raw.slice(step.agent.length + 2);
	raw = raw.replace(/^[~/][^\s:]*: /, "");
	const words = raw.split(" ").filter(Boolean);
	const brief = words.length > 6 ? `${words.slice(0, 6).join(" ")}…` : words.join(" ");
	return brief.length > 40 ? `${brief.slice(0, 39)}…` : brief;
}
