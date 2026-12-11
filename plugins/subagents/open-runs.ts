/**
 * brook 11-17 (replaces 11-13 "leaves when received"): every finished row (OK, failed, stopped, paused) leaves the rows
 * config.json knobs.subagents.closeAfterSeconds (60) after it finished; the result stays in the chat. By finish time, so a run
 * renamed or resumed under a new id (and its children) leaves too. subagent action=close still drops one at once; a run
 * that left can still be steered.
 * The parent session's open runs: every run it saw live stays listed until then.
 * Only the line and phone rows read this; the live list (sessionJobs: footer, tracker, check clock, doctor) stays running-only.
 * On globalThis: a /reload keeps the open runs.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "../core/config.ts";
import { subagentKnobs } from "./config.ts";
import { runsDir, sessionJobs, taskWords, type Job } from "./subagent-widget.ts";

const store = (): Map<string, Set<string>> => ((globalThis as any).__phiOpenSubagents ??= new Map());
const of = (session: string) => { const m = store(); let s = m.get(session); if (!s) m.set(session, s = new Set()); return s; };

/** @public used by tests via jiti */
export function markOpen(session: string, ids: string[]): void { const s = of(session); for (const id of ids) s.add(id); }
/** Close one run (exact id or unique prefix); returns the closed id, or undefined when it is not open. */
export function closeOpen(session: string, id: string): string | undefined {
	const s = of(session), hits = s.has(id) ? [id] : [...s].filter(x => x.startsWith(id));
	if (hits.length !== 1) return undefined;
	s.delete(hits[0]!);
	return hits[0];
}
export function clearOpen(session?: string): void { if (session) store().delete(session); else store().clear(); }

/** A finished run's finish time: endedAt, else its last update. */
const finishedAt = (j: Job & { endedAt?: number }) => j.endedAt ?? j.updatedAt ?? j.startedAt ?? 0;
const closeAfterMs = () => subagentKnobs(readConfig().knobs).closeAfterSeconds * 1000;

function readJob(dir: string, id: string): (Job & { revivedFrom?: string; endedAt?: number }) | undefined {
	try {
		const s = JSON.parse(readFileSync(join(dir, id, "status.json"), "utf8"));
		const steps = Array.isArray(s.steps) ? s.steps : [];
		return { asyncId: s.runId ?? id, sessionFile: s.sessionId, asyncDir: join(dir, id), status: s.state, mode: s.mode, agents: steps.map((x: any) => x.agent).filter(Boolean), startedAt: s.startedAt, updatedAt: s.lastUpdate, steps, revivedFrom: s.revivedFrom, endedAt: typeof s.endedAt === "number" ? s.endedAt : undefined };
	} catch { return undefined; }
}

/** Live runs plus the session's done-but-open runs. A run revived (steer/resume) from an open run takes its place. */
export function openJobs(session: string | undefined, dir = runsDir(), now = Date.now()): Job[] {
	const live = sessionJobs(session, dir);
	if (!session) return live;
	markOpen(session, live.map(j => j.asyncId));
	const liveIds = new Set(live.map(j => j.asyncId));
	const s = of(session);
	for (const j of live) { const from = readJob(dir, j.asyncId)?.revivedFrom; if (from && s.has(from)) s.delete(from); }
	// Workflow children are drawn inside their workflow row: an open workflow keeps them; never list them on their own.
	const done: Job[] = [];
	const keep = closeAfterMs();
	for (const id of [...s]) if (!liveIds.has(id)) { const j = readJob(dir, id); if (j && now - finishedAt(j) < keep) done.push(j); else s.delete(id); }
	const kids = new Set([...live, ...done].flatMap(j => j.mode === "workflow" ? (j.steps ?? []).map(x => x.runId).filter(Boolean) as string[] : []));
	for (const id of kids) if (!liveIds.has(id)) { const j = readJob(dir, id); if (j && !done.some(d => d.asyncId === id)) done.push(j); }
	// (Children are pulled in only by a workflow still shown; a left workflow's children left with it or on their own clock.)
	return [...live, ...done].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
}


const dur = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60)}m` : `${Math.floor(s / 60)}m${s % 60}s`; };
const ago = (ms: number) => { const m = Math.max(0, Math.floor(ms / 60_000)); return m >= 60 ? `${Math.floor(m / 60)}h ago` : `${m}m ago`; };

/**
 * 4u for brook, 11-12: `status` with no id is one line per open run, like Codex list_agents:
 * `id8  role  state  age  task`. Running: time used; otherwise: since its last activity. No paths, no footer.
 */
export function compactStatus(jobs: Job[], now = Date.now()): string {
	const kids = new Set(jobs.flatMap(j => j.mode === "workflow" ? (j.steps ?? []).map(s => s.runId).filter(Boolean) as string[] : []));
	const lines = jobs.filter(j => !kids.has(j.asyncId)).map(j => {
		const step = j.steps?.find(s => s.status === "running") ?? j.steps?.[0];
		const running = j.status === "running" || j.status === "queued" || j.status === "pending";
		const state = j.status === "complete" || j.status === "completed" ? "done" : j.status;
		const age = running ? dur(now - (j.startedAt ?? now)) : ago(now - (j.updatedAt ?? j.startedAt ?? now));
		const role = j.mode === "workflow" ? `workflow×${j.steps?.length ?? 0}` : (step?.agent ?? j.agents?.[0] ?? "agent");
		return [j.asyncId.slice(0, 8), role, state, age, taskWords(step, j.description)].filter(Boolean).join("  ");
	});
	return lines.length ? lines.join("\n") : "No open subagent runs.";
}
