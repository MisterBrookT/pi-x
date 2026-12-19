// brook 12-14 (docs/agents.md, build step 3): the run store. One append-only `<PHI_HOME>/runs/<id>.jsonl` per run. Engine
// events (engine.ts RunEvent) and the hub's own lines share the file; a hub line has a `hub` field and replay skips it.
// Hub lines: `run` (who started it, where), `start` (a session to start: role, prompt; written with the events, before the
// effect runs, so a restart can start it again), `session` (the pi session and tmux session that run a token), `ask`.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RunEvent, RunState } from "./engine.ts";
import { replay } from "./engine.ts";

export const runsDir = () => join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "runs");

export type HubLine =
	| { hub: "run"; parent?: string; cwd: string; by: "command" | "tool" | "page" }
	| { hub: "start"; token: string; state: string; role: string; prompt: string; attempt: number }
	| { hub: "session"; token: string; session: string; tmux: string; cwd: string }
	| { hub: "ask"; token: string; question: string; options: string[] }
	| { hub: "rejected"; token: string; why: string }
	| { hub: "command"; token: string; argv: string[]; timeout?: number };
type Line = RunEvent | HubLine;

export interface StoredRun { state: RunState; hub: HubLine[] }

const isHub = (l: Line): l is HubLine => "hub" in l;

/** A run file's text -> its state and hub lines. A torn last line (the hub died mid-write) is dropped. */
function parseRun(text: string): StoredRun | undefined {
	const raw = text.split("\n").filter(l => l.trim()), lines: Line[] = [];
	raw.forEach((l, i) => { try { lines.push(JSON.parse(l) as Line); } catch (e) { if (i < raw.length - 1) throw new Error(`run log line ${i + 1}: ${String(e)}`); } });
	const state = replay(lines.filter((l): l is RunEvent => !isHub(l)));
	return state && { state, hub: lines.filter(isHub) };
}

/** Every run in the store (the hub reads them once at start, then keeps them in memory). */
export function readRuns(dir = runsDir()): StoredRun[] {
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter(f => f.endsWith(".jsonl")).sort().flatMap(f => {
		try { const r = parseRun(readFileSync(join(dir, f), "utf8")); return r ? [r] : []; } catch { return []; }
	});
}

/** Append lines in one write (the events of one decision and its hub lines land together). */
export function appendRun(id: string, lines: Line[], dir = runsDir()): void {
	if (!lines.length) return;
	mkdirSync(dir, { recursive: true });
	appendFileSync(join(dir, `${id}.jsonl`), lines.map(l => `${JSON.stringify(l)}\n`).join(""));
}
