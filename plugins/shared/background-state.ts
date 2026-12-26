import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Session-local coordination via Pi's shared bus, not extension module globals. */
export const BACKGROUND_STATE_QUERY = "phi:background-state:query";
/** Emitted with { id, state } when a background job ends, so todo steps waiting on it can be refreshed. */
export const BACKGROUND_JOB_END = "phi:background-job-end";
/** Emitted when running jobs or their next health check change, so remote views can refresh. */
export const BACKGROUND_CHANGED = "phi:background-changed";
export interface BackgroundState {
	running: number;
	/** Of these, the jobs that go on while Pi restarts (job/disk.ts). */
	kept?: number;
	/** Helpers (subagent runs) still running. */
	subagents?: number;
	/** Earliest scheduled health check (epoch ms) among running jobs, if any. */
	nextLook?: number;
	/** A running job's last printed N/M with its short name, e.g. "rerun 40/100". */
	progress?: string;
	/** Every job this session still remembers (running and finished), for the phone inspector (brook 11-25 workspace). */
	jobs?: JobInfo[];
}
/** A background job's life: running, then exactly one end state. */
export type JobState = "running" | "completed" | "failed" | "stopped";
/** For exhaustive switches over a union: a new member is a type error here until every switch handles it. */
export function unreachable(x: never): never { throw new Error(`unhandled case: ${JSON.stringify(x)}`); }
/** One background job as the phone inspector lists it. fullOutputPath and tail stay on the Mac (the hub reads them for the log route). */
export interface JobInfo { id: string; command: string; label: string; state: JobState; started: number; ended?: number; exit?: number; last?: string; fullOutputPath?: string; tail?: string }

export function backgroundState(pi: Pick<ExtensionAPI, "events">): BackgroundState {
	const state: BackgroundState = { running: 0 };
	pi.events.emit(BACKGROUND_STATE_QUERY, state);
	return state;
}
