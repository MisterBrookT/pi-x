// brook 12-13 (docs/agents.md): a workflow as a graph: state kinds, edges, guards and durations, shared by the engine,
// the lint and the TLA+ generator.
import type { AskState, Choice, Guard, State, Target, Workflow } from "./config.ts";

export type Kind = "agent" | "fanout" | "run" | "choose" | "ask" | "end";
export function kindOf(s: State): Kind {
	if ("end" in s) return "end";
	if ("ask" in s) return "ask";
	if ("fanout" in s) return "fanout";
	if ("agent" in s) return "agent";
	if ("run" in s) return "run";
	return "choose";
}

export interface Edge { from: string; to: string; via: "next" | "choose" | "catch" | "option" | "rounds"; label?: string; maxRounds?: number; outOfRounds?: string; only?: string }
const edge = (from: string, t: Target, via: Edge["via"], label?: string): Edge =>
	typeof t === "string" ? { from, to: t, via, label } : { from, to: t.go, via, label, maxRounds: t.maxRounds, outOfRounds: t.outOfRounds, only: t.only };
export const choiceEdge = (from: string, c: Choice): Edge =>
	({ from, to: "go" in c ? c.go : c.else, via: "choose", label: "if" in c ? c.if : "else", maxRounds: c.maxRounds, outOfRounds: c.outOfRounds, only: c.only });
/** brook 12-20: where a spent round limit goes (`outOfRounds`), as its own edge. */
const roundsEdges = (es: Edge[]): Edge[] => es.flatMap(e => e.outOfRounds === undefined ? [] : [{ from: e.from, to: e.outOfRounds, via: "rounds" as const, label: `${e.to} out of rounds` }]);

/** The guard that applies to an agent, fan-out or run state: its own fields over the workflow's defaults. */
export function guardOf(wf: Workflow, name: string): Guard {
	const s = wf.states[name] as Guard, d = wf.defaults ?? {};
	return { timeout: s.timeout ?? d.timeout, idle: s.idle ?? d.idle, retry: s.retry ?? d.retry ?? 0, catch: s.catch ?? d.catch };
}

/** The edges out of a state when it succeeds (`next` or `choose`). */
export function flowEdges(name: string, s: State): Edge[] {
	if ("choose" in s && s.choose) return s.choose.map(c => choiceEdge(name, c));
	if ("next" in s && s.next !== undefined) return [edge(name, s.next, "next")];
	return [];
}

/** Every edge out of a state: success, catch, ask options. */
export function edgesOf(wf: Workflow, name: string): Edge[] {
	const s = wf.states[name]!, k = kindOf(s);
	if (k === "ask") {
		const a = s as AskState;
		const out = [...Object.entries(a.options).map(([o, t]) => edge(name, t, "option", o)), edge(name, a.catch, "catch")];
		return [...out, ...roundsEdges(out)];
	}
	const out = flowEdges(name, s);
	if (k === "agent" || k === "fanout" || k === "run") { const c = guardOf(wf, name).catch; if (c !== undefined) out.push(edge(name, c, "catch")); }
	return [...out, ...roundsEdges(out)];
}

export const edgeKey = (e: Pick<Edge, "from" | "to">): string => `${e.from}->${e.to}`;

const DUR = /^(\d+(?:\.\d+)?)(s|m|h|d)$/;
const UNIT = { s: 1e3, m: 6e4, h: 3.6e6, d: 8.64e7 } as const;
/** "20m" -> ms; undefined when not a duration. */
export function ms(d: string | undefined): number | undefined {
	const m = d === undefined ? null : DUR.exec(d);
	return m ? Number(m[1]) * UNIT[m[2] as keyof typeof UNIT] : undefined;
}
