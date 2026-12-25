// brook 12-14 (docs/agents.md, build step 3): the hub runs subagents. The runner feeds inputs to the pure engine
// (engine.ts decide), appends the events to the run log (store.ts) and only then carries out the effects:
//   start_session -> a plain pi in the hub's tmux (tmux.ts, launchPi) with PHI_AGENT, PHI_RUN, the parent's PI_SESSION_ID;
//   run_command   -> the argv (no shell) in the run's cwd; JSON stdout -> finish, exit != 0 -> failed, bad JSON -> bad_result;
//   stop_session  -> kill that tmux session;  ask_brook -> a note to the parent session, a push, an `agents` page event.
// At most `cap` (2) subagents run at once across every run; the rest queue in order. A timer ticks the next deadline
// (absolute times from the log); a watch every few seconds turns a gone tmux session into `crashed` and a busy session into
// a heartbeat. On start it replays every open run and reattaches by session id; a token that already has a session is
// never started again, and a finished state is never touched.
import { execFile, execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { HubContext } from "../shared/hub-plugin.ts";
import { quiet, quietly } from "../shared/stale.ts";
import type { Agents, ResultSchema, Workflows } from "./config.ts";
import { decide, nextDeadline, type Decision, type Input, type RunState } from "./engine.ts";
import { lintWorkflow } from "./lint.ts";
import { appendRun, readRuns, runsDir, type HubLine } from "./store.ts";
import type { Sessions } from "./tmux.ts";
import { checkResult } from "./values.ts";

type Effect = Decision["effects"][number];
type StartLine = Extract<HubLine, { hub: "start" }>;
type CommandLine = Extract<HubLine, { hub: "command" }>;
const commandLines = (d: Decision): CommandLine[] => d.effects.flatMap(e => e.type === "run_command" ? [{ hub: "command" as const, token: e.token, argv: e.argv, ...(e.timeout !== undefined ? { timeout: e.timeout } : {}) }] : []);
interface Run { state: RunState; hub: HubLine[] }
interface Live { run: string; token: string; tmux: string; session: string; cwd: string }

export interface RunnerOptions {
	ctx: HubContext;
	sessions: Sessions;
	load: () => Promise<{ agents: Agents; workflows: Workflows }>;
	dir?: string;
	cap?: number;
	now?: () => number;
	/** How often the watch checks tmux and the hub's live sessions (ms). */
	watchMs?: number;
	/** A busy session counts as a heartbeat at most this often (ms). */
	beatMs?: number;
	/** The hub's port, for the subagent's own hub link (PHI_REMOTE_PORT); asked at each start. */
	hubPort?: () => number | undefined;
	/** Prompts longer than this go to a file the session reads first. */
	inlinePrompt?: number;
	/** Delay before a finished session is closed, so its finish call returns first (ms). */
	closeAfterMs?: number;
}

/** The watch: tmux liveness and the session's own activity (heartbeat). 10 s: a crash is seen within seconds, at a few
 * `tmux list-sessions` calls a minute. */
const WATCH_MS = 10_000;
const startLines = (d: Decision): StartLine[] => d.effects.flatMap(e => e.type === "start_session" ? [{ hub: "start" as const, token: e.token, state: e.state, role: e.role, prompt: e.prompt, attempt: e.attempt }] : []);
const fail = (status: number, error: string) => ({ status, body: { error } });
const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
const FINISH = (schema?: ResultSchema) => `\n\n---\nWhen you are done, call the \`finish\` tool once with \`result\`${schema ? ` shaped ${JSON.stringify(schema)}` : ""}. If you cannot do it, call \`finish\` with \`failed\` and why.`;

export function orphanRecipient(sessions: { id: string; cwd: string; role?: string }[], cwd: string): string | undefined {
	const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
	const inDir = sessions.filter(s => inside(cwd, s.cwd));
	return inDir.sort((a, b) => b.cwd.length - a.cwd.length)[0]?.id ?? sessions.find(s => s.role === "desk")?.id;
}

export function createRunner(o: RunnerOptions) {
	const dir = o.dir ?? runsDir(), cap = o.cap ?? 2, now = o.now ?? Date.now;
	const runs = new Map<string, Run>();
	const live = new Map<string, Live>(); // token key -> its session
	const queue: { run: string; line: StartLine }[] = [];
	// When each token's tmux session was up (a counter); a tmux list taken before that cannot say it is gone.
	const upAt = new Map<string, number>();
	let seq = 0;
	const beats = new Map<string, number>(), nudged = new Set<string>(), busySeen = new Set<string>(), rejected = new Map<string, number>();
	let timer: ReturnType<typeof setTimeout> | undefined, watch: ReturnType<typeof setInterval> | undefined, closed = false;
	const key = (run: string, token: string) => `${run}/${token}`;
	const write = (id: string, lines: Parameters<typeof appendRun>[1]) => appendRun(id, lines, dir);

	// ------------------------------------------------------------ inputs
	function feed(id: string, input: Input): Decision | undefined {
		const r = runs.get(id);
		if (!r) return undefined;
		const d = decide(r.state, input);
		if (!d.events.length) return d;
		const starts = startLines(d);
		const asks = d.effects.flatMap(e => e.type === "ask_brook" ? [{ hub: "ask" as const, token: e.token, question: e.question, options: e.options }] : []);
		const cmds = commandLines(d);
		write(id, [...d.events, ...starts, ...asks, ...cmds]); // the log first; effects after, so a crash in between replays safely
		r.state = d.state!; r.hub.push(...starts, ...asks, ...cmds);
		for (const c of cmds) command(id, r, c);
		for (const l of starts) queue.push({ run: id, line: l });
		for (const e of d.effects) if (e.type === "stop_session") stop(id, e.token); else if (e.type === "ask_brook") askBrook(id, e);
		// A finished session closes a moment later (its finish call returns first); a crashed one is cleaned up now.
		for (const ev of d.events) if (ev.type === "slot_ok") stop(id, ev.token, o.closeAfterMs ?? 3000); else if (ev.type === "slot_error") stop(id, ev.token);
		if (r.state.status !== "running") ended(r);
		else if (d.events.some(e => e.type === "entered")) o.ctx.publish("agents", summary(r));
		pump(); arm();
		return d;
	}

	function ended(r: Run): void {
		const s = r.state, parent = parentOf(r);
		const line = `[workflow] run ${s.id} ended ${s.status}${s.reason ? ` (${s.reason})` : ""}. Results: GET /api/agents/runs/${s.id} or \`/run status ${s.id}\`.`;
		if (parent) o.ctx.note?.(parent, line);
		o.ctx.notify({ title: `${s.name}: ${s.status}`, body: s.goal.slice(0, 120), session: parent ?? "", tag: `run-${s.id}` });
		o.ctx.publish("agents", summary(r));
	}

	function askBrook(id: string, e: Extract<Effect, { type: "ask_brook" }>): void {
		const r = runs.get(id)!, parent = parentOf(r), recipient = parent || orphanRecipient(o.ctx.liveSessions(), cwdOf(r));
		const line = `[workflow] run ${id} asks: ${e.question} Options: ${e.options.join(", ")}. Answer with \`/run answer ${id} <option>\` (or cancel it).`;
		if (recipient) { o.ctx.note?.(recipient, line); o.ctx.queue(recipient, line); }
		o.ctx.notify({ title: `${r.state.name} needs you`, body: e.question.slice(0, 140), session: recipient ?? "", tag: `ask-${id}` });
		o.ctx.publish("agents", summary(r));
	}

	// ------------------------------------------------------------ run states (brook 12-20)
	/** Run a `run` state's argv in the run's cwd. No shell: each argument is one already-rendered string. */
	function command(id: string, r: Run, c: CommandLine): void {
		const why = (w: string) => { const l: HubLine = { hub: "rejected", token: c.token, why: w.slice(-2000) }; write(id, [l]); r.hub.push(l); };
		execFile(c.argv[0]!, c.argv.slice(1), { cwd: cwdOf(r), timeout: c.timeout, maxBuffer: 16 << 20, encoding: "utf8" }, quietly((err: Error | null, stdout: string, stderr: string) => {
			if (closed || !isRunning(r.state, c.token)) return;
			if (err) { why(`exit ${String((err as { code?: unknown }).code ?? err.message)}: ${stderr || err.message}`); feed(id, { type: "error", token: c.token, error: "failed", now: now() }); return; }
			let result: unknown;
			try { result = JSON.parse(stdout); } catch { why(`stdout is not JSON: ${stdout.slice(0, 500)}`); feed(id, { type: "error", token: c.token, error: "bad_result", now: now() }); return; }
			feed(id, { type: "finish", token: c.token, result, now: now() });
		}));
	}

	// ------------------------------------------------------------ sessions
	const running = () => live.size;
	function pump(): void {
		while (!closed && queue.length && running() < cap) {
			const next = queue.shift()!;
			const r = runs.get(next.run);
			if (!r || !isRunning(r.state, next.line.token) || live.has(key(next.run, next.line.token))) continue;
			void quiet(() => launch(next.run, r, next.line));
		}
	}

	const isRunning = (s: RunState, token: string) => s.status === "running" && s.slots.some(x => x.token === token && x.status === "running");

	async function launch(id: string, r: Run, l: StartLine): Promise<void> {
		const tmux = `${id}-${l.token}`, session = randomUUID(), k = key(id, l.token);
		const cwd = workdir(r, id, l);
		live.set(k, { run: id, token: l.token, tmux, session, cwd });
		const schema = (r.state.workflow.states[l.state] as { result?: ResultSchema }).result;
		let prompt = l.prompt + FINISH(schema);
		if (prompt.length > (o.inlinePrompt ?? 8000)) {
			const f = join(dir, id, `${l.token}.md`);
			mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, prompt);
			prompt = `Your task is in ${f}. Read it first, then do it.`;
		}
		const parent = parentOf(r);
		const env: Record<string, string> = { PHI_AGENT: l.role, PHI_RUN: `${id}:${l.state}:${l.token}`, ...(parent ? { PI_SESSION_ID: parent } : {}), ...(o.hubPort?.() ? { PHI_REMOTE_PORT: String(o.hubPort()) } : {}), ...(process.env.PHI_HOME ? { PHI_HOME: process.env.PHI_HOME } : {}), ...(process.env.PI_CODING_AGENT_DIR ? { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR } : {}) };
		// The session line goes first: a hub that dies right after the start reattaches by these ids instead of starting twice.
		const line: HubLine = { hub: "session", token: l.token, session, tmux, cwd };
		write(id, [line]); r.hub.push(line);
		try {
			await o.sessions.start({ name: tmux, cwd, sessionId: session, title: `${r.state.name}: ${l.state} ${l.token}`, prompt, env });
			upAt.set(k, ++seq);
			o.ctx.publish("agents", summary(r));
		} catch {
			live.delete(k);
			feed(id, { type: "error", token: l.token, error: "crashed", now: now() });
		}
	}

	/** A role with `worktree: true` works in its own git worktree beside the run's folder (agents/<run>-<token>). */
	function workdir(r: Run, id: string, l: StartLine): string {
		const cwd = cwdOf(r);
		if (!loaded?.agents[l.role]?.worktree) return cwd;
		try {
			const top = execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
			const wt = join(dirname(top), `${basename(top)}-${id}-${l.token}`);
			execFileSync("git", ["-C", top, "worktree", "add", "-q", "-b", `agents/${id}-${l.token}`, wt], { stdio: "ignore" });
			return wt;
		} catch { return cwd; }
	}

	/** The token's session leaves the cap now; its tmux session is killed after `delay` (idempotent). */
	function stop(id: string, token: string, delay = 0): void {
		const k = key(id, token), l = live.get(k);
		const qi = queue.findIndex(q => q.run === id && q.line.token === token);
		if (qi >= 0) queue.splice(qi, 1);
		if (!l) return;
		live.delete(k);
		const kill = () => void quiet(() => o.sessions.stop(l.tmux));
		if (delay) { const t = setTimeout(quietly(kill), delay); t.unref?.(); } else kill();
		pump();
	}

	// ------------------------------------------------------------ time
	function arm(): void {
		if (timer) clearTimeout(timer);
		timer = undefined;
		if (closed) return;
		const next = Math.min(...[...runs.values()].map(r => nextDeadline(r.state) ?? Infinity));
		if (next !== Infinity) { timer = setTimeout(quietly(tick), Math.min(Math.max(0, next - now()), 2 ** 31 - 1)); timer.unref?.(); }
		const open = [...runs.values()].some(r => r.state.status === "running");
		if (open && !watch) { watch = setInterval(quietly(() => void quiet(check)), o.watchMs ?? WATCH_MS); watch.unref?.(); }
		if (!open && watch) { clearInterval(watch); watch = undefined; }
	}

	function tick(): void {
		timer = undefined;
		for (const r of runs.values()) if (r.state.status === "running") feed(r.state.id, { type: "tick", now: now() });
		arm();
	}

	/** Gone tmux sessions -> crashed; busy sessions -> heartbeat; a session that stopped working without finish -> one nudge. */
	async function check(): Promise<void> {
		if (closed || !live.size) return;
		const asked = seq, alive = await o.sessions.list();
		const hubLive = new Map(o.ctx.liveSessions().map(s => [s.id, s]));
		for (const [k, l] of [...live]) {
			const r = runs.get(l.run);
			if (!r || !isRunning(r.state, l.token) || (upAt.get(k) ?? Infinity) > asked) continue;
			if (alive && !alive.has(l.tmux)) { live.delete(k); feed(l.run, { type: "error", token: l.token, error: "crashed", now: now() }); continue; }
			watchOne(k, l, hubLive.get(l.session)?.busy);
		}
		pump();
	}
	function watchOne(k: string, l: Live, busy: boolean | undefined): void {
		if (busy) {
			busySeen.add(k);
			if (now() - (beats.get(k) ?? 0) >= (o.beatMs ?? 60_000)) { beats.set(k, now()); feed(l.run, { type: "heartbeat", token: l.token, now: now() }); }
		} else if (busy === false && busySeen.has(k) && !nudged.has(k)) {
			nudged.add(k);
			o.ctx.queue(l.session, "You stopped without calling `finish`. Call `finish` now with your result (or `failed` and why); the run waits on it.");
		}
	}

	// ------------------------------------------------------------ views
	const parentOf = (r: Run) => (r.hub.find(h => h.hub === "run") as Extract<HubLine, { hub: "run" }> | undefined)?.parent;
	const cwdOf = (r: Run) => (r.hub.find(h => h.hub === "run") as Extract<HubLine, { hub: "run" }> | undefined)?.cwd ?? process.cwd();
	function summary(r: Run) {
		const s = r.state, sessions = new Map(r.hub.flatMap(h => h.hub === "session" ? [[h.token, h]] : []));
		const ask = s.ask && (r.hub.filter(h => h.hub === "ask" && h.token === s.ask!.token).at(-1) as Extract<HubLine, { hub: "ask" }> | undefined);
		return {
			id: s.id, name: s.name, goal: s.goal, status: s.status, reason: s.reason, at: s.at, parent: parentOf(r), cwd: cwdOf(r),
			slots: s.slots.map(x => ({ status: x.status, token: x.token, attempt: x.attempt, item: x.item, error: x.error, session: x.token ? sessions.get(x.token)?.session : undefined, tmux: x.token ? sessions.get(x.token)?.tmux : undefined })),
			...(ask ? { ask: { token: ask.token, question: ask.question, options: ask.options } } : {}),
		};
	}

	// ------------------------------------------------------------ the API the routes use
	let loaded: { agents: Agents; workflows: Workflows } | undefined;
	async function start(b: { workflow?: string; goal?: string; parent?: string; cwd?: string; by?: "command" | "tool" | "page" }) {
		loaded = await o.load();
		const name = String(b.workflow ?? ""), goal = String(b.goal ?? "").trim(), wf = loaded.workflows[name];
		if (!wf) return fail(404, `no workflow "${name}" (workflows: ${Object.keys(loaded.workflows).join(", ")})`);
		if (!goal) return fail(400, "a goal is needed");
		const problems = lintWorkflow(wf, loaded.agents);
		if (problems.length) return fail(400, `workflow ${name} does not pass its lint: ${problems.join("; ")}`);
		const id = `${name}-${stamp(now())}-${randomBytes(2).toString("hex")}`;
		const head: HubLine = { hub: "run", cwd: b.cwd || process.cwd(), by: b.by ?? "command", ...(b.parent ? { parent: String(b.parent).slice(0, 100) } : {}) };
		write(id, [head]);
		runs.set(id, { state: undefined as unknown as RunState, hub: [head] });
		const d = decide(undefined, { type: "start", id, name, workflow: wf, goal, now: now() });
		const starts = startLines(d), cmds = commandLines(d);
		write(id, [...d.events, ...starts, ...cmds]);
		const r = runs.get(id)!; r.state = d.state!; r.hub.push(...starts, ...cmds);
		for (const c of cmds) command(id, r, c);
		for (const s of starts) queue.push({ run: id, line: s });
		pump(); arm();
		o.ctx.publish("agents", summary(r));
		return { status: 200, body: summary(r) };
	}

	function finish(id: string, b: { token?: string; result?: unknown; failed?: string }) {
		const r = runs.get(id), token = String(b.token ?? "");
		if (!r) return fail(404, `no run ${id}`);
		if (!isRunning(r.state, token)) return { status: 409, body: { error: "this task is no longer running (an old attempt, or the run moved on)", ignored: true } };
		if (b.failed !== undefined) { feed(id, { type: "error", token, error: "failed", now: now() }); return { status: 200, body: { ok: true, failed: true } }; }
		const schema = (r.state.workflow.states[r.state.at] as { result?: ResultSchema }).result, k = key(id, token);
		if (schema && !checkResult(schema, b.result) && (rejected.get(k) ?? 0) < 2) {
			rejected.set(k, (rejected.get(k) ?? 0) + 1);
			const line: HubLine = { hub: "rejected", token, why: "result does not match the schema" };
			write(id, [line]); r.hub.push(line);
			return { status: 422, body: { error: `result must match ${JSON.stringify(schema)}; call finish again`, schema, left: 2 - rejected.get(k)! } };
		}
		feed(id, { type: "finish", token, result: b.result, now: now() });
		return { status: 200, body: { ok: true, status: runs.get(id)!.state.status, at: runs.get(id)!.state.at } };
	}

	const byId = (id: string) => runs.get(id);
	return {
		start, finish,
		heartbeat: (id: string, token: string) => runs.has(id) ? (feed(id, { type: "heartbeat", token, now: now() }), { status: 200, body: { ok: true } }) : fail(404, `no run ${id}`),
		error: (id: string, token: string, error: "crashed" | "failed" | "bad_result") => runs.has(id) ? (feed(id, { type: "error", token, error, now: now() }), { status: 200, body: { ok: true } }) : fail(404, `no run ${id}`),
		answer: (id: string, token: string | undefined, option: string) => {
			const r = runs.get(id);
			if (!r) return fail(404, `no run ${id}`);
			const t = token ?? r.state.ask?.token;
			if (!t || r.state.ask?.token !== t) return fail(409, "this run is not asking");
			const d = feed(id, { type: "answer", token: t, option, now: now() });
			return d?.events.length ? { status: 200, body: summary(r) } : fail(400, `no option "${option}"`);
		},
		cancel: (id: string, reason?: string) => runs.has(id) ? (feed(id, { type: "cancel", reason: reason || "cancelled", now: now() }), { status: 200, body: summary(runs.get(id)!) }) : fail(404, `no run ${id}`),
		list: () => [...runs.values()].sort((a, b) => b.state.time - a.state.time).map(summary),
		get: (id: string) => { const r = byId(id); return r && { ...summary(r), results: r.state.results }; },
		/** Hub start: replay open runs; reattach to their sessions by id; queue tokens that never got one. */
		resume() {
			for (const s of readRuns(dir)) {
				const id = s.state.id;
				runs.set(id, s);
				if (s.state.status !== "running") continue;
				for (const x of s.state.slots) {
					if (x.status !== "running" || !x.token) continue;
					const cmd = s.hub.filter((h): h is CommandLine => h.hub === "command" && h.token === x.token).at(-1);
					if (cmd) { command(id, s, cmd); continue; } // a check is deterministic: run it again
					const sess = s.hub.filter(h => h.hub === "session" && h.token === x.token).at(-1) as Extract<HubLine, { hub: "session" }> | undefined;
					if (sess) { live.set(key(id, x.token), { run: id, token: x.token, tmux: sess.tmux, session: sess.session, cwd: sess.cwd }); upAt.set(key(id, x.token), 0); }
					else { const l = s.hub.filter((h): h is StartLine => h.hub === "start" && h.token === x.token).at(-1); if (l) queue.push({ run: id, line: l }); }
				}
			}
			void quiet(async () => { loaded = await o.load(); });
			tick(); // deadlines that passed while the hub was down
			void quiet(check);
			pump();
		},
		/** How many sessions run now and how many wait (tests, the doctor). */
		load: () => ({ running: running(), queued: queue.length, timer: !!timer, watch: !!watch }),
		close() { closed = true; if (timer) clearTimeout(timer); if (watch) clearInterval(watch); timer = watch = undefined; },
	};
}
export type Runner = ReturnType<typeof createRunner>;
