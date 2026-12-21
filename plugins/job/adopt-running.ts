import type { Tracker } from "../shared/tracker.ts";
import { taskWords } from "../shared/subagent-line.ts";

type RunningJob = { asyncId: string; mode?: string; agents?: string[]; status?: string; steps?: { runId?: string; agent?: string; label?: string; description?: string; task?: string; sessionName?: string }[] };

/** A run's label in the background note: its task in a few words, not just "worker" (brook 11-18: "it doesn't have any information"). */
const runLabel = (j: RunningJob): string => taskWords(j.steps?.[0]) || (j.agents ?? []).join(", ") || "subagent";

/**
 * After /reload pi-subagents auto-resumes a workflow under a NEW id and emits no start event,
 * so the tracker never saw it and the line lost its "check HH:MM" (brook 11-10). Adopt any
 * running top-level run this session owns that the tracker does not know yet.
 */
export function adoptRunning(tracker: Tracker, subagents: Map<string, { mode: string; agents: string[] }>, jobs: RunningJob[], now = Date.now()): void {
	const children = new Set(jobs.flatMap(j => j.mode === "workflow" ? (j.steps ?? []).map(s => s.runId).filter(Boolean) as string[] : []));
	for (const j of jobs) {
		if (children.has(j.asyncId) || tracker.get("subagent", j.asyncId)) continue;
		const agents = j.agents ?? [];
		subagents.set(j.asyncId, { mode: j.mode ?? "single", agents });
		tracker.started("subagent", j.asyncId, runLabel(j), now);
	}
	// A run seen starting got only its agent name; name its task once the run's status file has it.
	for (const j of jobs) { const t = tracker.get("subagent", j.asyncId), l = runLabel(j); if (t && t.label !== l && t.label === ((j.agents ?? []).join(", ") || "subagent")) t.label = l; }
}

/** Drop tracked helpers no longer running (a reload-stopped workflow never sends "complete"; brook 11-10 saw "3 agents" for 2). */
export function dropFinished(tracker: Tracker, subagents: Map<string, unknown>, jobs: RunningJob[], now = Date.now(), graceMs = 15_000): void {
	const live = new Set(jobs.map(j => j.asyncId));
	for (const id of [...subagents.keys()]) {
		const t = tracker.get("subagent", id);
		if (live.has(id) || (t && now - t.at < graceMs)) continue;
		subagents.delete(id); tracker.ended("subagent", id);
	}
}
