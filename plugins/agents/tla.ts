// brook 12-13 (docs/agents.md, Checks; refer/tla/notes.md): one TLA+ spec per workflow, generated from its config: a fixed
// template plus generated per-state operators. Agents and run commands are unfair (they may finish, fail, crash or never act); the engine is
// weakly fair, timers included. Checked: Termination, NoOrphans, EndsStay. The twin spec (timers off) must fail
// Termination, which shows the timeouts do the work. Results are not modelled: a fan-out's items and a choose's branch are
// nondeterministic, which over-approximates every run, so a proof here holds for any result.
import type { FanoutState, Workflow } from "./config.ts";
import { edgesOf, guardOf, kindOf } from "./graph.ts";

export interface Spec { module: string; tla: string; cfg: string; cfgNoTimers: string }

const q = (s: string) => `"${s.replace(/"/g, "")}"`;
const set = (xs: string[]) => `{${xs.join(", ")}}`;
/** `Op(s) == CASE s = "a" -> 1 [] ... [] OTHER -> dflt` */
const op = (name: string, rows: [string, string][], dflt: string) =>
	`${name}(s) == ${rows.length ? `CASE ${rows.map(([k, v]) => `s = ${q(k)} -> ${v}`).join("\n  [] ")}\n  [] OTHER -> ${dflt}` : dflt}`;
const eop = (name: string, rows: [string, string][], dflt: string) => op(name, rows, dflt).replace(`${name}(s) ==`, `${name}(e) ==`).replace(/\bs = /g, "e = ");

export function generateTla(name: string, wf: Workflow, items = 3): Spec {
	const module = `Workflow_${name.replace(/\W/g, "_")}`;
	const names = Object.keys(wf.states);
	const kinds = names.map(n => [n, kindOf(wf.states[n]!)] as const);
	const edges = names.flatMap(n => edgesOf(wf, n)).filter(e => e.to in wf.states).map((e, i) => ({ ...e, id: `e${i + 1}` }));
	const hasFan = kinds.some(([, k]) => k === "fanout");
	const work = kinds.filter(([, k]) => k === "agent" || k === "fanout" || k === "run").map(([n]) => n);
	const retryMax = Math.max(0, ...work.map(n => guardOf(wf, n).retry ?? 0));
	const out = (n: string, via: string[]) => set(edges.filter(e => e.from === n && via.includes(e.via)).map(e => q(e.id)));
	const catchOf = (n: string) => edges.find(e => e.from === n && e.via === "catch")?.id;
	const bounded = edges.filter(e => e.maxRounds !== undefined);
	const ends = kinds.filter(([, k]) => k === "end").map(([n]) => q(n));
	const defs = [
		`States == ${set(names.map(q))}`,
		`Edges == ${set(edges.map(e => q(e.id)))}`,
		`Bounded == ${set(bounded.map(e => q(e.id)))}`,
		`Terminal == ${set([...ends, q("_partial"), q("_failed")])}`,
		`Slots == 1..${hasFan ? items : 1}`,
		op("Kind", kinds.map(([n, k]) => [n, q(k)]), q("end")),
		op("Width", work.map(n => [n, kindOf(wf.states[n]!) === "fanout" ? "Cardinality(Slots)" : "1"]), "0"),
		op("Cap", work.map(n => [n, String((wf.states[n] as FanoutState).fanout?.maxConcurrency ?? (kindOf(wf.states[n]!) === "fanout" ? items : 1))]), "0"),
		op("Tol", work.map(n => [n, String((wf.states[n] as FanoutState).fanout?.tolerate ?? 0)]), "0"),
		op("Retry", work.map(n => [n, String(guardOf(wf, n).retry ?? 0)]), "0"),
		op("Flow", names.map(n => [n, out(n, ["next", "choose", "option"])]), "{}"),
		op("Catch", names.map(n => [n, q(catchOf(n) ?? "none")]), q("none")),
		eop("To", edges.map(e => [e.id, q(e.to)]), q("_failed")),
		eop("Max", edges.map(e => [e.id, String(e.maxRounds ?? 0)]), "0"),
		eop("Out", edges.filter(e => e.outOfRounds !== undefined).map(e => [e.id, q(e.outOfRounds!)]), q("_partial")),
		eop("Keep", edges.map(e => [e.id, e.only !== undefined && kindOf(wf.states[e.to]!) === "fanout" ? "TRUE" : "FALSE"]), "FALSE"),
	];
	const tla = TEMPLATE.replace("$MODULE", module).replace("$NAME", name).replace("$DEFS", defs.join("\n\n")).replace("$ATT", String(retryMax + 1)).replaceAll("$START", q(wf.start));
	const cfg = (spec: string) => `\\* generated from workflows.config.ts (${name}); do not edit\nSPECIFICATION ${spec}\nINVARIANTS TypeOK NoOrphans\nPROPERTIES Termination EndsStay\n`;
	return { module, tla, cfg: cfg("Spec"), cfgNoTimers: cfg("SpecNoTimers") };
}

const TEMPLATE = String.raw`---------------------------- MODULE $MODULE ----------------------------
(* Generated from workflows.config.ts, workflow "$NAME", by plugins/agents/tla.ts. Do not edit. *)
EXTENDS Naturals, FiniteSets

$DEFS

None == [i \in Slots |-> "none"]
Fresh == [i \in Slots |-> TRUE]

VARIABLES phase, st, att, alive, rounds
vars == <<phase, st, att, alive, rounds>>

TypeOK ==
  /\ phase \in States \cup Terminal
  /\ st \in [Slots -> {"none", "queued", "running", "ok", "failed"}]
  /\ att \in [Slots -> 0..$ATT]
  /\ alive \in [Slots -> BOOLEAN]
  /\ rounds \in [Bounded -> Nat]

Running == {i \in Slots : st[i] = "running"}
Failed  == {i \in Slots : st[i] = "failed"}
Busy    == {i \in Slots : st[i] \in {"queued", "running"}}

(* Entering a state: an agent gets one queued slot; a fan-out any number of items (a redo keeps some finished). *)
SlotsFor(t, keep) ==
  IF Kind(t) \in {"agent", "run"} THEN {[i \in Slots |-> IF i = 1 THEN "queued" ELSE "none"]}
  ELSE IF Kind(t) = "fanout" THEN [Slots -> {"queued", "none"} \cup (IF keep THEN {"ok"} ELSE {})]
  ELSE {None}

Enter(t, keep) ==
  /\ phase' = t
  /\ att' = [i \in Slots |-> 0]
  /\ alive' = Fresh
  /\ st' \in SlotsFor(t, keep)

(* Taking an edge; a round limit reached ends the run as partial, or enters its outOfRounds state. Leaving cancels every running slot. *)
Go(e) ==
  IF e \in Bounded /\ rounds[e] + 1 >= Max(e)
  THEN IF Out(e) = "_partial" THEN /\ phase' = "_partial" /\ st' = None /\ UNCHANGED <<att, alive, rounds>>
       ELSE /\ UNCHANGED rounds /\ Enter(Out(e), FALSE)
  ELSE /\ rounds' = IF e \in Bounded THEN [rounds EXCEPT ![e] = @ + 1] ELSE rounds
       /\ Enter(To(e), Keep(e))

GoCatch == IF Catch(phase) = "none"
           THEN phase' = "_failed" /\ st' = None /\ UNCHANGED <<att, alive, rounds>>
           ELSE Go(Catch(phase))

(* An error in slot i: retried while attempts are left, else failed. *)
Fail(i) == st' = [st EXCEPT ![i] = IF att[i] <= Retry(phase) THEN "queued" ELSE "failed"]

(* ---------------- agents and brook: no fairness, they may never act ---------------- *)
Finish(i) == st[i] = "running" /\ alive[i] /\ st' = [st EXCEPT ![i] = "ok"] /\ UNCHANGED <<phase, att, alive, rounds>>
Error(i)  == st[i] = "running" /\ alive[i] /\ Fail(i) /\ UNCHANGED <<phase, att, alive, rounds>>
Crash(i)  == st[i] = "running" /\ alive[i] /\ alive' = [alive EXCEPT ![i] = FALSE] /\ UNCHANGED <<phase, st, att, rounds>>
Answer    == Kind(phase) = "ask" /\ \E e \in Flow(phase) : Go(e)

(* ---------------- the engine: weakly fair ---------------- *)
Start(i) ==
  /\ phase \in States /\ Kind(phase) \in {"agent", "fanout", "run"}
  /\ st[i] = "queued" /\ Cardinality(Running) < Cap(phase) /\ Cardinality(Failed) <= Tol(phase)
  /\ st' = [st EXCEPT ![i] = "running"]
  /\ att' = [att EXCEPT ![i] = @ + 1]
  /\ alive' = [alive EXCEPT ![i] = TRUE]
  /\ UNCHANGED <<phase, rounds>>

Settle ==
  /\ phase \in States /\ Kind(phase) \in {"agent", "fanout", "run"}
  /\ IF Cardinality(Failed) > Tol(phase) THEN GoCatch
     ELSE Busy = {} /\ \E e \in Flow(phase) : Go(e)

Choose == phase \in States /\ Kind(phase) = "choose" /\ \E e \in Flow(phase) : Go(e)

(* Deadlines: may fire any time a slot runs, so the proof holds for any timeout value. *)
Timeout(i) == st[i] = "running" /\ Fail(i) /\ UNCHANGED <<phase, att, alive, rounds>>
AskTimeout == phase \in States /\ Kind(phase) = "ask" /\ GoCatch

Init == /\ phase = $START
        /\ st \in SlotsFor($START, FALSE)
        /\ att = [i \in Slots |-> 0]
        /\ alive = Fresh
        /\ rounds = [e \in Bounded |-> 0]

Ended == phase \in Terminal /\ UNCHANGED vars   \* final states stutter on purpose

Agents == \E i \in Slots : Finish(i) \/ Error(i) \/ Crash(i)
Timers == (\E i \in Slots : Timeout(i)) \/ AskTimeout
Engine == (\E i \in Slots : Start(i)) \/ Settle \/ Choose
Next   == Engine \/ Timers \/ Agents \/ Answer \/ Ended

Spec         == Init /\ [][Next]_vars /\ WF_vars(Engine \/ Timers)
SpecNoTimers == Init /\ [][Next]_vars /\ WF_vars(Engine)   \* the twin: timers never forced to fire; must FAIL

(* ---------------- properties ---------------- *)
NoOrphans   == phase \in Terminal => Running = {}
Termination == <>(phase \in Terminal)
EndsStay    == [](phase \in Terminal => [](phase \in Terminal))
=============================================================================
`;
