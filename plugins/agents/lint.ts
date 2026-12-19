// brook 12-13 (docs/agents.md, Checks): config lint, run as a plain test on every workflow in workflows.config.ts.
// Every role named exists; every state reaches an end; every loop has a round limit; every agent state has timeouts and
// handles every error; no unreachable state; names, schemas and durations are well formed.
import type { Agents, AskState, FanoutState, RunState as RunCmdState, State, Workflow } from "./config.ts";
import type { Edge } from "./graph.ts";
import { edgeKey, edgesOf, flowEdges, guardOf, kindOf, ms } from "./graph.ts";

const roleOf = (s: State): string | undefined => "fanout" in s ? s.fanout.agent : "agent" in s ? s.agent : undefined;

/** Strongly connected components (Tarjan) of the edges; an edge inside one lies on a loop. */
function loopEdges(names: string[], edges: Edge[]): Edge[] {
	const index = new Map<string, number>(), low = new Map<string, number>(), comp = new Map<string, number>();
	const stack: string[] = [], on = new Set<string>();
	let i = 0, c = 0;
	const visit = (v: string): void => {
		index.set(v, i); low.set(v, i++); stack.push(v); on.add(v);
		for (const e of edges.filter(e => e.from === v)) {
			if (!index.has(e.to)) { visit(e.to); low.set(v, Math.min(low.get(v)!, low.get(e.to)!)); }
			else if (on.has(e.to)) low.set(v, Math.min(low.get(v)!, index.get(e.to)!));
		}
		if (low.get(v) === index.get(v)) { let w: string; do { w = stack.pop()!; on.delete(w); comp.set(w, c); } while (w !== v); c++; }
	};
	for (const n of names) if (!index.has(n)) visit(n);
	return edges.filter(e => comp.get(e.from) === comp.get(e.to));
}

/** Edges on a loop that has no `maxRounds` edge; none = every loop is bounded, so every run ends. */
const unboundedLoop = (names: string[], edges: Edge[]): Edge[] => loopEdges(names, edges.filter(e => e.maxRounds === undefined));

function reach(from: string[], step: (n: string) => string[]): Set<string> {
	const seen = new Set(from), todo = [...from];
	while (todo.length) for (const m of step(todo.pop()!)) if (!seen.has(m)) { seen.add(m); todo.push(m); }
	return seen;
}

function checkGuard(wf: Workflow, name: string, at: string): string[] {
	const s = wf.states[name]!, g = guardOf(wf, name), out: string[] = [];
	if (ms(g.timeout) === undefined) out.push(`${at}: no timeout (set it or defaults.timeout)`);
	if (kindOf(s) !== "run" && ms(g.idle) === undefined) out.push(`${at}: no idle timeout (set it or defaults.idle)`);
	if (g.catch === undefined) out.push(`${at}: errors timeout, idle, crashed, failed, bad_result are not handled (set catch or defaults.catch)`);
	if (!flowEdges(name, s).length) out.push(`${at}: no next or choose`);
	return out;
}

function checkFanout(s: FanoutState, at: string): string[] {
	const f = s.fanout, out: string[] = [];
	if (f.maxConcurrency !== undefined && f.maxConcurrency < 1) out.push(`${at}: maxConcurrency must be at least 1`);
	if (f.tolerate !== undefined && f.tolerate < 0) out.push(`${at}: tolerate must be 0 or more`);
	return out;
}

function checkChoose(s: State, at: string): string[] {
	const c = "choose" in s ? s.choose : undefined;
	if (!c) return [];
	if (!c.length) return [`${at}: empty choose`];
	return "if" in c.at(-1)! ? [`${at}: choose must end with an else`] : [];
}

function checkEdge(wf: Workflow, e: Edge, at: string): string[] {
	const out: string[] = [], to = wf.states[e.to];
	if (!to) out.push(`${at}: goes to unknown state "${e.to}"`);
	if (e.only !== undefined && (!to || kindOf(to) !== "fanout")) out.push(`${at}: only "${e.only}" targets a state that is not a fanout`);
	if (e.maxRounds !== undefined && e.maxRounds < 1) out.push(`${at}: maxRounds must be at least 1`);
	return out;
}

function checkState(wf: Workflow, name: string, agents: Agents): string[] {
	const s = wf.states[name]!, k = kindOf(s), at = `state ${name}`, out: string[] = [];
	const role = roleOf(s);
	if (role !== undefined && !(role in agents)) out.push(`${at}: role "${role}" is not in agents.config.ts`);
	if (k === "agent" || k === "fanout" || k === "run") out.push(...checkGuard(wf, name, at));
	if (k === "run") { const r = (s as RunCmdState).run; if (!Array.isArray(r) || !r.length || r.some(a => typeof a !== "string" || !a)) out.push(`${at}: run must be a non-empty argv (strings)`); }
	if (k === "fanout") out.push(...checkFanout(s as FanoutState, at));
	if (k === "ask" && ms((s as AskState).timeout) === undefined) out.push(`${at}: ask needs a timeout`);
	out.push(...checkChoose(s, at));
	for (const e of edgesOf(wf, name)) out.push(...checkEdge(wf, e, at));
	return out;
}

/** Problems in one workflow; [] = clean. */
export function lintWorkflow(wf: Workflow, agents: Agents): string[] {
	const names = Object.keys(wf.states), out: string[] = [];
	if (!(wf.start in wf.states)) return [`start "${wf.start}" is not a state`];
	for (const n of names) out.push(...checkState(wf, n, agents));
	const edges = names.flatMap(n => edgesOf(wf, n)).filter(e => e.to in wf.states);
	const fwd = (n: string) => edges.filter(e => e.from === n).map(e => e.to);
	const reached = reach([wf.start], fwd);
	for (const n of names) if (!reached.has(n)) out.push(`state ${n}: unreachable from ${wf.start}`);
	const ends = names.filter(n => kindOf(wf.states[n]!) === "end");
	const toEnd = reach(ends, n => edges.filter(e => e.to === n).map(e => e.from));
	for (const n of names) if (!toEnd.has(n)) out.push(`state ${n}: never reaches an end`);
	for (const e of unboundedLoop(names, edges)) out.push(`edge ${edgeKey(e)}: on a loop with no maxRounds`);
	return out;
}

/** Problems in every workflow, prefixed by its name. */
export const lintWorkflows = (wfs: Record<string, Workflow>, agents: Agents): string[] =>
	Object.entries(wfs).flatMap(([name, wf]) => lintWorkflow(wf, agents).map(p => `${name}: ${p}`));

// brook 12-19 (desk: "The harness has no tool named session"): a role with a tools allowlist whose prompt tells it to use a
// tool not on the list. A prompt names a tool in backticks: `session assign`, `chat`, `job`.
const PROMPT_TOOLS = ["session", "check", "chat", "question", "job", "subagent", "finish", "history_search", "history_read", "web_search", "fetch_content", "edit", "write"] as const;
/** Tools a role's prompt names (in backticks, first word) that its `tools` list leaves out; [] = consistent. */
export function lintRoleTools(agents: Agents, text: (name: string) => string | undefined): string[] {
	const out: string[] = [];
	for (const [name, role] of Object.entries(agents)) {
		if (!role.tools) continue;
		const named = new Set([...(text(name) ?? "").matchAll(/`([a-z_]+)[^`]*`/g)].map(m => m[1]!).filter(t => (PROMPT_TOOLS as readonly string[]).includes(t)));
		for (const t of named) if (!role.tools.includes(t)) out.push(`role ${name}: its prompt says \`${t}\` but ${t} is not in its tools`);
	}
	return out;
}
