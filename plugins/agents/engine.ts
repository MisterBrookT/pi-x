// brook 12-13 (docs/agents.md, build step 2): the workflow engine core. `decide(state, input)` is pure, no I/O: it returns
// the events to append to the run log and the effects to run after they are written (t3code). `apply` folds one event
// into the state, so a run's state is a replay of its log (Temporal). Time comes in on each input (`now`), never read.
import type { AskState, EndStatus, FanoutState, ResultSchema, RunState as RunCmdState, State, Target, Workflow } from "./config.ts";
import type { Edge } from "./graph.ts";
import { edgeKey, flowEdges, guardOf, kindOf, ms } from "./graph.ts";
import { checkResult, pickChoice, render, resolveOver } from "./values.ts";

/** The built-in agent errors; each is retried `retry` times, then goes to `catch`. */
type ErrorName = "timeout" | "idle" | "crashed" | "failed" | "bad_result";

interface Slot {
	item?: unknown;
	status: "queued" | "running" | "ok" | "failed";
	attempt: number;
	token?: string;
	deadline?: number;
	idleAt?: number;
	result?: unknown;
	error?: ErrorName | "cancelled";
}
export interface RunState {
	id: string;
	name: string;
	workflow: Workflow;
	goal: string;
	status: "running" | EndStatus;
	reason?: string;
	at: string;
	/** Each finished state's result; a fan-out's is the array of its slots' results (null = failed). */
	results: Record<string, unknown>;
	/** A fan-out's items, kept for a redo round. */
	items: Record<string, unknown[]>;
	last?: string;
	/** How often each edge with `maxRounds` was taken. */
	rounds: Record<string, number>;
	slots: Slot[];
	ask?: { token: string; deadline: number };
	seq: number;
	time: number;
}

/** What comes in: from the hub (start, cancel, tick), from an agent session (finish, heartbeat, error), from brook (answer). */
export type Input =
	| { type: "start"; id: string; name: string; workflow: Workflow; goal: string; now: number }
	| { type: "finish"; token: string; result: unknown; now: number }
	| { type: "heartbeat"; token: string; now: number }
	| { type: "error"; token: string; error: "crashed" | "failed" | "bad_result"; now: number }
	| { type: "answer"; token: string; option: string; now: number }
	| { type: "tick"; now: number }
	| { type: "cancel"; reason?: string; now: number };

/** What goes in the run log. */
export type RunEvent =
	| { type: "started"; id: string; name: string; workflow: Workflow; goal: string; time: number }
	| { type: "entered"; state: string; time: number; edge?: string; items?: unknown[]; keep?: number[] }
	| { type: "slot_started"; slot: number; token: string; deadline?: number; idleAt?: number; time: number }
	| { type: "heartbeat"; token: string; idleAt: number; time: number }
	| { type: "slot_ok"; token: string; result: unknown; time: number }
	| { type: "slot_error"; token: string; error: ErrorName | "cancelled"; retry: boolean; time: number }
	| { type: "completed"; state: string; result: unknown; time: number }
	| { type: "asked"; token: string; deadline: number; time: number }
	| { type: "ended"; status: EndStatus; reason?: string; time: number };

/** What the hub does after writing the events. */
type Effect =
	| { type: "start_session"; run: string; state: string; token: string; role: string; prompt: string; item?: unknown; attempt: number }
	| { type: "stop_session"; run: string; token: string }
	| { type: "run_command"; run: string; state: string; token: string; argv: string[]; timeout?: number }
	| { type: "ask_brook"; run: string; token: string; question: string; options: string[] };

export interface Decision { events: RunEvent[]; effects: Effect[]; state: RunState | undefined }

// ---------------------------------------------------------------- apply (replay)
const withSlot = (s: RunState, token: string, f: (x: Slot) => Slot): RunState =>
	({ ...s, slots: s.slots.map(x => x.token === token && x.status === "running" ? f(x) : x) });

function enteredSlots(s: RunState, e: Extract<RunEvent, { type: "entered" }>): Slot[] {
	const st = s.workflow.states[e.state]!, k = kindOf(st);
	if (k === "agent" || k === "run") return [{ status: "queued", attempt: 0 }];
	if (k !== "fanout") return [];
	const prev = (s.results[e.state] ?? []) as unknown[], keep = new Set(e.keep ?? []);
	return (e.items ?? []).map((item, i) => keep.has(i) ? { item, status: "ok", attempt: 0, result: prev[i] } : { item, status: "queued", attempt: 0 });
}

function apply(s: RunState | undefined, e: RunEvent): RunState {
	if (e.type === "started") return { id: e.id, name: e.name, workflow: e.workflow, goal: e.goal, status: "running", at: e.workflow.start, results: {}, items: {}, rounds: {}, slots: [], seq: 0, time: e.time };
	if (!s) throw new Error(`run log: ${e.type} before started`);
	s = { ...s, time: e.time };
	switch (e.type) {
		case "entered": {
			const rounds = e.edge ? { ...s.rounds, [e.edge]: (s.rounds[e.edge] ?? 0) + 1 } : s.rounds;
			const items = e.items ? { ...s.items, [e.state]: e.items } : s.items;
			return { ...s, at: e.state, rounds, items, slots: enteredSlots(s, e), ask: undefined };
		}
		case "slot_started":
			return { ...s, seq: s.seq + 1, slots: s.slots.map((x, i) => i === e.slot ? { ...x, status: "running", attempt: x.attempt + 1, token: e.token, deadline: e.deadline, idleAt: e.idleAt, error: undefined } : x) };
		case "heartbeat": return withSlot(s, e.token, x => ({ ...x, idleAt: e.idleAt }));
		case "slot_ok": return withSlot(s, e.token, x => ({ ...x, status: "ok", result: e.result }));
		case "slot_error": return withSlot(s, e.token, x => ({ ...x, status: e.retry ? "queued" : "failed", error: e.error }));
		case "completed": return { ...s, results: { ...s.results, [e.state]: e.result }, last: e.state };
		case "asked": return { ...s, seq: s.seq + 1, ask: { token: e.token, deadline: e.deadline } };
		case "ended": return { ...s, status: e.status, reason: e.reason, ask: undefined };
	}
}

/** A run log (events in order) -> the run's state. */
export const replay = (events: Iterable<RunEvent>): RunState | undefined => {
	let s: RunState | undefined;
	for (const e of events) s = apply(s, e);
	return s;
};

/** Events -> lines for the append-only `runs/<id>.jsonl`. */
export const toJsonl = (events: RunEvent[]): string => events.map(e => `${JSON.stringify(e)}\n`).join("");

/** A run log's text -> state. A torn last line (the hub died mid-write) is dropped; a bad line elsewhere throws. */
export function replayJsonl(text: string): RunState | undefined {
	const lines = text.split("\n"), events: RunEvent[] = [];
	lines.forEach((l, i) => {
		if (!l.trim()) return;
		try { events.push(JSON.parse(l) as RunEvent); } catch (e) { if (i < lines.length - 1 && lines.slice(i + 1).some(x => x.trim())) throw new Error(`run log line ${i + 1}: ${String(e)}`); }
	});
	return replay(events);
}

// ---------------------------------------------------------------- decide
class Step {
	events: RunEvent[] = [];
	effects: Effect[] = [];
	s: RunState | undefined;
	readonly now: number;
	constructor(s: RunState | undefined, now: number) { this.s = s; this.now = now; }
	get run(): RunState { return this.s!; }
	emit(e: RunEvent): void { this.events.push(e); this.s = apply(this.s, e); }
	get state(): State { return this.run.workflow.states[this.run.at]!; }
}

const NONE = (s: RunState | undefined): Decision => ({ events: [], effects: [], state: s });

export function decide(s: RunState | undefined, input: Input): Decision {
	if (input.type === "start") {
		if (s) return NONE(s);
		const d = new Step(undefined, input.now);
		d.emit({ type: "started", id: input.id, name: input.name, workflow: input.workflow, goal: input.goal, time: input.now });
		enter(d, input.workflow.start);
		return { events: d.events, effects: d.effects, state: d.s };
	}
	if (!s || s.status !== "running") return NONE(s);
	const d = new Step(s, input.now);
	switch (input.type) {
		case "finish": finish(d, input.token, input.result); break;
		case "heartbeat": heartbeat(d, input.token); break;
		case "error": slotError(d, input.token, input.error); break;
		case "answer": answer(d, input.token, input.option); break;
		case "tick": tick(d); break;
		case "cancel": end(d, "failed", input.reason ?? "cancelled"); break;
	}
	return { events: d.events, effects: d.effects, state: d.s };
}

const running = (d: Step, token: string): Slot | undefined => d.run.slots.find(x => x.token === token && x.status === "running");

function finish(d: Step, token: string, result: unknown): void {
	if (!running(d, token)) return; // stale token: an old round or a retried attempt
	const schema = (d.state as { result?: ResultSchema }).result;
	if (schema && !checkResult(schema, result)) return slotError(d, token, "bad_result");
	d.emit({ type: "slot_ok", token, result, time: d.now });
	settle(d);
}

function heartbeat(d: Step, token: string): void {
	if (!running(d, token)) return;
	const idle = ms(guardOf(d.run.workflow, d.run.at).idle);
	if (idle !== undefined) d.emit({ type: "heartbeat", token, idleAt: d.now + idle, time: d.now });
}

function slotError(d: Step, token: string, error: ErrorName): void {
	const slot = running(d, token);
	if (!slot) return;
	const retry = slot.attempt <= (guardOf(d.run.workflow, d.run.at).retry ?? 0);
	d.emit({ type: "slot_error", token, error, retry, time: d.now });
	if (error !== "crashed") d.effects.push({ type: "stop_session", run: d.run.id, token });
	settle(d);
}

function tick(d: Step): void {
	const a = d.run.ask;
	if (a && d.now >= a.deadline) return go(d, catchEdge(d));
	for (const x of d.run.slots) {
		if (x.status !== "running" || !x.token) continue;
		if (x.deadline !== undefined && d.now >= x.deadline) slotError(d, x.token, "timeout");
		else if (x.idleAt !== undefined && d.now >= x.idleAt) slotError(d, x.token, "idle");
		if (d.run.status !== "running") return;
	}
}

function answer(d: Step, token: string, option: string): void {
	const st = d.state as AskState;
	if (d.run.ask?.token !== token || !(option in st.options)) return;
	go(d, toEdge(d.run.at, st.options[option]!, "option"));
}

/** When the next deadline falls (for the hub's timer), or undefined. */
export function nextDeadline(s: RunState): number | undefined {
	if (s.status !== "running") return undefined;
	const all = s.slots.filter(x => x.status === "running").flatMap(x => [x.deadline, x.idleAt]);
	all.push(s.ask?.deadline);
	const ts = all.filter((t): t is number => t !== undefined);
	return ts.length ? Math.min(...ts) : undefined;
}

// ---------------------------------------------------------------- moving between states
const toEdge = (from: string, t: Target, via: Edge["via"]): Edge =>
	typeof t === "string" ? { from, to: t, via } : { from, to: t.go, via, maxRounds: t.maxRounds, outOfRounds: t.outOfRounds, only: t.only };

/** The current state's catch edge (every error, after its retries), or undefined: the run fails. */
function catchEdge(d: Step): Edge | undefined {
	const st = d.state;
	const c = kindOf(st) === "ask" ? (st as AskState).catch : guardOf(d.run.workflow, d.run.at).catch;
	return c === undefined ? undefined : toEdge(d.run.at, c, "catch");
}

function end(d: Step, status: EndStatus, reason?: string): void {
	for (const x of d.run.slots) if (x.status === "running" && x.token) {
		d.emit({ type: "slot_error", token: x.token, error: "cancelled", retry: false, time: d.now });
		d.effects.push({ type: "stop_session", run: d.run.id, token: x.token });
	}
	d.emit({ type: "ended", status, reason, time: d.now });
}

function go(d: Step, e: Edge | undefined, why = "no edge"): void {
	if (!e) return end(d, "failed", `${d.run.at}: ${why}`);
	const key = edgeKey(e);
	if (e.maxRounds !== undefined && (d.run.rounds[key] ?? 0) + 1 >= e.maxRounds)
		return e.outOfRounds === undefined ? end(d, "partial", `${key}: ${e.maxRounds} rounds`) : enter(d, e.outOfRounds);
	enter(d, e.to, e.maxRounds !== undefined ? key : undefined, e.only);
}

function enter(d: Step, name: string, edge?: string, only?: string): void {
	const st = d.run.workflow.states[name];
	if (!st) return end(d, "failed", `no state ${name}`);
	const k = kindOf(st);
	if (k === "fanout") return enterFanout(d, name, st as FanoutState, edge, only);
	d.emit({ type: "entered", state: name, edge, time: d.now });
	if (k === "end") return end(d, (st as { end: EndStatus }).end);
	if (k === "choose") return follow(d, d.run.last ? d.run.results[d.run.last] : undefined);
	if (k === "ask") return askBrook(d, st as AskState);
	startQueued(d);
}

function enterFanout(d: Step, name: string, st: FanoutState, edge?: string, only?: string): void {
	const old = d.run.items[name];
	let items: unknown[], keep: number[] = [];
	if (only && old) {
		const redo = d.run.last ? (d.run.results[d.run.last] as Record<string, unknown> | undefined)?.[only] : undefined;
		const named = new Set(Array.isArray(redo) ? redo.map(r => typeof r === "number" ? r : old.findIndex(x => JSON.stringify(x) === JSON.stringify(r))) : []);
		const prev = (d.run.results[name] ?? []) as unknown[];
		items = old;
		keep = named.size === 0 || [...named].every(i => i < 0) ? [] : old.map((_, i) => i).filter(i => !named.has(i) && prev[i] != null);
	} else items = resolveOver(d.run, st.fanout.over);
	d.emit({ type: "entered", state: name, edge, items, keep, time: d.now });
	settle(d);
}

function askBrook(d: Step, st: AskState): void {
	const token = `t${d.run.seq + 1}`, timeout = ms(st.timeout) ?? 0;
	d.emit({ type: "asked", token, deadline: d.now + timeout, time: d.now });
	d.effects.push({ type: "ask_brook", run: d.run.id, token, question: render(st.ask, d.run), options: Object.keys(st.options) });
}

function startQueued(d: Step): void {
	const st = d.state, g = guardOf(d.run.workflow, d.run.at);
	if (kindOf(st) === "run") return startCommand(d, st as RunCmdState);
	const fan = kindOf(st) === "fanout" ? (st as FanoutState).fanout : undefined;
	const cap = fan ? (fan.maxConcurrency ?? Infinity) : 1, role = fan ? fan.agent : (st as { agent: string }).agent;
	const tpl = (st as { prompt?: string }).prompt ?? (fan ? "{{goal}}\n\nYour task: {{item}}" : "{{goal}}");
	for (let i = 0; i < d.run.slots.length; i++) {
		const live = d.run.slots.filter(x => x.status === "running").length, x = d.run.slots[i]!;
		if (live >= cap) break;
		if (x.status !== "queued") continue;
		const token = `t${d.run.seq + 1}`, run = ms(g.timeout), idle = ms(g.idle);
		d.emit({ type: "slot_started", slot: i, token, deadline: run === undefined ? undefined : d.now + run, idleAt: idle === undefined ? undefined : d.now + idle, time: d.now });
		d.effects.push({ type: "start_session", run: d.run.id, state: d.run.at, token, role, prompt: render(tpl, d.run, x.item), item: x.item, attempt: d.run.slots[i]!.attempt });
	}
}

/** A run state: one command, its argv rendered element by element (one template -> one argument, no shell). */
function startCommand(d: Step, st: RunCmdState): void {
	const x = d.run.slots[0];
	if (!x || x.status !== "queued") return;
	const token = `t${d.run.seq + 1}`, timeout = ms(guardOf(d.run.workflow, d.run.at).timeout);
	d.emit({ type: "slot_started", slot: 0, token, deadline: timeout === undefined ? undefined : d.now + timeout, time: d.now });
	d.effects.push({ type: "run_command", run: d.run.id, state: d.run.at, token, argv: st.run.map(a => render(a, d.run)), timeout });
}

/** After a slot changed: start what may start, then finish or fail the state once it can no longer change. */
function settle(d: Step): void {
	const st = d.state, slots = d.run.slots;
	const tolerate = kindOf(st) === "fanout" ? ((st as FanoutState).fanout.tolerate ?? 0) : 0;
	const failed = slots.filter(x => x.status === "failed");
	if (failed.length > tolerate) {
		const why = failed.at(-1)!.error;
		const live = slots.filter(x => x.status === "running" && x.token);
		for (const x of live) { d.emit({ type: "slot_error", token: x.token!, error: "cancelled", retry: false, time: d.now }); d.effects.push({ type: "stop_session", run: d.run.id, token: x.token! }); }
		return go(d, catchEdge(d), `unhandled ${why}`);
	}
	startQueued(d);
	if (d.run.slots.some(x => x.status === "queued" || x.status === "running")) return;
	const result = kindOf(st) === "fanout" ? d.run.slots.map(x => x.status === "ok" ? x.result : null) : d.run.slots[0]!.result;
	d.emit({ type: "completed", state: d.run.at, result, time: d.now });
	follow(d, result);
}

/** Leave a finished state along `next` or the first matching `choose` branch. */
function follow(d: Step, result: unknown): void {
	const edges = flowEdges(d.run.at, d.state);
	const e = "choose" in d.state && d.state.choose ? pickChoice(d.run.at, d.state.choose, result) : edges[0];
	go(d, e, "no branch matched");
}
