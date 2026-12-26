import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, readFile, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { launchPi, piCommand } from "../shared/launch.ts";
import { PHI_TMUX, tmuxServer } from "../shared/tmux-server.ts";
import { sessionRole } from "../shared/session-role.ts";
import { kvGet } from "../shared/phidb.ts";
import { read } from "../shared/event-log.ts";
import { noteRestart, sessionJobs, stateOf } from "../job/disk.ts";
import { livePiPid } from "../chat/live-session-id.ts";

const run = promisify(execFile);
const WAIT = 30_000, POLL = 250, STOP = 30_000;
const effects = "History, saved todos and running jobs survive; a job that waits for a heavy slot does not start. In-process workers stop, detached runs may continue. The open worker list and check timer reset; tracked sessions re-arm checks.";
type Hub = (path: string) => Promise<{ status: number; body: unknown }>;
type Identity = { role?: string; parent?: string };
type Saved = Identity & { file: string; cwd: string };
type Row = Identity & { id: string; name: string; cwd: string; busy: boolean; stale?: boolean };
type Meta = Row & { pid: number; jobs?: number; jobList?: { id: string; state: string; label?: string }[]; subagents?: { runId?: string; agent?: string; running?: boolean; state?: string }[] };
type Options = { socket?: string; hub?: Hub; timeoutMs?: number; saved?: (id: string) => Promise<Identity> };

// A name match wins; else read only the first line of each file and match the header id (names can carry another id).
export async function findSessionFile(id: string, sessionsDir?: string): Promise<string | undefined> {
	const { sessionFileById, sessionIdOf, remoteSessionsDir } = await import("../shared/session-file.ts");
	const dir = sessionsDir ?? remoteSessionsDir;
	const named = await sessionFileById(id, dir);
	if (named) return named;
	let subs: string[] = [];
	try { subs = await readdir(dir); } catch { return undefined; }
	for (const sub of subs) {
		if (sub.startsWith(".")) continue;
		let names: string[] = [];
		try { names = await readdir(join(dir, sub)); } catch { continue; }
		for (const n of names) {
			if (!n.endsWith(".jsonl")) continue;
			const f = join(dir, sub, n);
			if (await sessionIdOf(f) === id) return f;
		}
	}
	return undefined;
}

// Read only role entries, not a whole long conversation into memory. Check that --session can resume before stopping Pi.
export async function savedIdentity(id: string): Promise<Saved> {
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	const file = await findSessionFile(id, process.env.PI_CODING_AGENT_SESSION_DIR ?? (agentDir ? join(agentDir, "sessions") : undefined));
	if (!file) throw new Error(`No saved session file for ${id}: no file name or header id matches.`);
	const handle = await open(file);
	let role: string | undefined, headerCwd: string | undefined, header = false;
	try {
		for await (const line of handle.readLines()) {
			if (!header) {
				const first = JSON.parse(line) as { id?: string; cwd?: string };
				if (first.id !== id) throw new Error(`Wrong session header: ${file}`);
				headerCwd = typeof first.cwd === "string" ? first.cwd : undefined;
				header = true;
			} else if (line.includes('"phi-agent"')) role = sessionRole([JSON.parse(line)], role);
		}
	} finally { await handle.close(); }
	if (!header || !headerCwd) throw new Error(`Session ${id} has no saved cwd in ${file}.`);
	const parents = kvGet<Record<string, string>>("session-parents", {});
	const parent = parents[id] ?? read("session", id).findLast(e => e.event === "started")?.parent;
	return { role, parent: typeof parent === "string" && parent || undefined, file, cwd: headerCwd };
}

const alive = (pid: number) => {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try { process.kill(pid, 0); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ESRCH") return false; throw e; }
};

type Peer = { name: string; session: string; pid: number; cwd: string; status: string; movedTo?: string; parent?: string };
type Snapshot = { row?: Row; meta?: Meta };
type Tmux = (...args: string[]) => Promise<string>;

function validate(first: Peer, name: string, caller?: string) {
	const id = first.session;
	if (first.name !== name || first.movedTo || first.parent || !id || !/^[\w-]+$/.test(id)) throw new Error(`No exact session for ${name}.`);
	if (!caller || caller === id || first.pid === process.pid) throw new Error("Cannot restart your own session; ask another session.");
}

function verify(first: Peer, old: number, saved: Identity, { row, meta }: Snapshot) {
	const { name, session: id, cwd } = first;
	if (old && (!row || row.stale || !meta || meta.pid !== old || meta.id !== id || meta.cwd !== cwd || typeof meta.busy !== "boolean" || row.role !== saved.role)) throw new Error(`Cannot verify live ${name} with the hub; not stopping it.`);
	if (!old && meta && alive(meta.pid)) throw new Error(`Hub still has a live Pi for ${id}.`);
}

/** How many of its running jobs go on by themselves across a restart (job/disk.ts). */
const jobsThatGoOn = (id: string) => sessionJobs(id).filter(d => stateOf(d).is === "running").length;
/** The jobs that a restart would end: more run than go on by themselves. */
function endingJobs(meta: Meta): string | undefined {
	const jobs = meta.jobList?.filter(j => j.state === "running").map(j => `${j.id} ${j.label ?? ""}`.trim());
	return (jobs?.length ?? meta.jobs ?? 0) > jobsThatGoOn(meta.id) ? `jobs: ${jobs?.join(", ") || meta.jobs}` : undefined;
}
function work(meta: Meta, workers: string[], risks: string[]) {
	const jobs = endingJobs(meta); if (jobs) risks.push(jobs);
	for (const w of meta.subagents ?? []) if (w.running || w.state === "running") workers.push(w.runId ?? w.agent ?? "worker");
	if (!Array.isArray(meta.jobList) || !Array.isArray(meta.subagents)) risks.push("job/worker state unknown");
}

function samePeer(first: Peer, current: Peer) {
	return current.session === first.session && current.pid === first.pid && !current.movedTo && current.cwd === first.cwd;
}

/** The board also says busy while a job runs; a job that goes on is no reason to refuse. The hub's own busy still counts. */
const busyOnBoard = (p: Peer) => p.status === "busy" && !jobsThatGoOn(p.session);

function guard(first: Peer, current: Peer, old: number, { row, meta }: Snapshot, workers: string[], force: boolean) {
	const { name } = first;
	const risks: string[] = [];
	if (old && (row?.busy || meta?.busy)) risks.push("mid-turn");
	if (old && meta) work(meta, workers, risks);
	if (workers.length) risks.push(`workers: ${workers.join(", ")}`);
	if (old && !risks.length && busyOnBoard(current)) risks.push("busy on chat board");
	if (risks.length && !force) throw new Error(`${name}: ${risks.join("; ")}. Refused without force:true. ${effects}`);
	if (!samePeer(first, current)) throw new Error(`${name} changed during restart; retry.`);
	return risks;
}

async function replace(tmux: Tmux, pane: string, first: Peer, parent: string, sessionFile?: string): Promise<boolean> {
	const { name, session: id, cwd, pid: old } = first;
	// Let Pi finish shutdown before the replacement claims its chat name. Never kill a replacement with respawn -k.
	const prior = await tmux("show-options", "-p", "-v", "-t", pane, "remain-on-exit");
	await tmux("set-option", "-p", "-t", pane, "remain-on-exit", "on");
	try {
		const inspect = () => tmux("display-message", "-p", "-t", pane, "#{pane_pid} #{pane_dead}");
		if ((await inspect()) !== `${old} 0`) throw new Error(`Pane ${pane} changed; not stopping it.`);
		noteRestart(id, old);
		process.kill(old, "SIGTERM");
		const end = Date.now() + STOP;
		while (alive(old)) {
			if (Date.now() >= end) {
				const extra = Date.now() + STOP;
				while (alive(old) && Date.now() < extra) await delay(POLL);
				if (alive(old)) throw new Error(`${name} did not stop within ${STOP * 2} ms; it was left running.`);
			}
			await delay(POLL);
		}
		const command = piCommand({ session: sessionFile ?? id });
		try { await tmux("respawn-pane", "-t", pane, "-c", cwd, "-e", "PHI_AGENT=", "-e", `PI_SESSION_ID=${parent}`, `exec ${command}`); }
		catch { return false; }
	} finally {
		try { await tmux("set-option", "-p", "-t", pane, ...(prior ? ["remain-on-exit", prior] : ["-u", "remain-on-exit"])); } catch {}
	}
	return true;
}

function matches(next: Row | undefined, expected: Identity, first: Peer, title?: string) {
	return next && !next.stale && next.name === (title ?? first.name) && next.role === expected.role && next.parent === expected.parent && next.cwd === first.cwd;
}

function registered(m: Meta | undefined, p: Peer, name: string, id: string, old: number) {
	return m?.id === id && m.pid !== old && alive(m.pid) && p.name === name && p.session === id && p.pid === m.pid;
}

async function confirm(snapshot: () => Promise<Snapshot>, peer: () => Promise<Peer>, first: Peer, expected: Identity, title: string | undefined, timeout: number) {
	const { name, session: id, pid: old } = first;
	const end = Date.now() + timeout;
	let reason = "waiting for registration";
	do {
		await delay(POLL);
		try {
			const { row: next, meta: m } = await snapshot(), p = await peer();
			if (matches(next, expected, first, title) && registered(m, p, name, id, old)) return p.pid;
			reason = `hub pid ${m?.pid}, name ${next?.name}, role ${next?.role}, parent ${next?.parent}, board pid ${p.pid}`;
		} catch (e) { reason = String(e); }
	} while (Date.now() < end);
	throw new Error(`${name} restart not confirmed within ${timeout} ms: ${reason}. ${effects}`);
}

async function findPane(tmux: Tmux, old: number, socket: string, name: string) {
	const pane = old && (await tmux("list-panes", "-a", "-F", "#{pane_id} #{pane_pid}")).split("\n").find(s => s.endsWith(` ${old}`))?.split(" ")[0];
	if (old && !pane) throw new Error(`${name} pid ${old} is not a pane on ${socket}; not stopping it.`);
	return pane;
}

function exactName(raw?: string) {
	const name = raw?.trim();
	if (!name || !/^[a-z0-9._-]+$/.test(name) || /^\.+$/.test(name)) throw new Error("restart needs an exact top-level board name.");
	return name;
}

// eslint-disable-next-line complexity
export async function restart(raw: string | undefined, caller: string | undefined, force = false, options: Options = {}): Promise<string> {
	const name = exactName(raw);
	const { chatRoot, board } = await import("../chat/chat.ts");
	const peer = async () => JSON.parse(await readFile(join(chatRoot(), name, "me.json"), "utf8")) as Peer;
	const first = await peer(), { session: id, cwd } = first;
	validate(first, name, caller);
	await access(cwd);
	const saved = await (options.saved ?? savedIdentity)(id);
	const sessionFile = "file" in saved && typeof saved.file === "string" ? saved.file : undefined;
	const launchCwd = "cwd" in saved && typeof saved.cwd === "string" ? saved.cwd : cwd;
	await access(launchCwd);
	const hub = options.hub ?? (await import("../agents/run.ts")).hubClient();
	const snapshot = async () => {
		const groups = await hub("/api/groups");
		if (groups.status !== 200) throw new Error(`Hub groups: ${groups.status}`);
		const row = (groups.body as { sessions: Row[] }).sessions.find(s => s.id === id);
		if (!row) return {};
		const detail = await hub(`/api/sessions/${id}`);
		if (detail.status !== 200) throw new Error(`Hub session ${id}: ${detail.status}`);
		return { row, meta: (detail.body as { meta: Meta }).meta };
	};
	const socket = options.socket ?? PHI_TMUX;
	const tmux = async (...args: string[]) => (await run("tmux", ["-N", ...tmuxServer(socket), ...args], { timeout: STOP })).stdout.trim();
	const old = first.status !== "gone" && alive(first.pid) ? first.pid : 0;
	if (!sessionFile && old) throw new Error(`No saved session file for ${id}; restart it manually with session start --session-id ${id}.`);
	const duplicate = await livePiPid(id, tmuxServer(socket));
	if (duplicate && duplicate !== old) throw new Error(`session ${id} already has a live Pi (pid ${duplicate}); refusing a duplicate.`);
	if (board().some(p => p.session === id && p.pid !== old)) throw new Error(`Duplicate live session ${id}; not restarting.`);
	const pane = await findPane(tmux, old, socket, name);
	const tmuxName = pane ? await tmux("display-message", "-p", "-t", pane, "#{session_name}") : name;
	const state = await snapshot();
	verify(first, old, saved, state);
	const parent = state.row ? state.row.parent : saved.parent;
	const env = { PHI_AGENT: "", PI_SESSION_ID: parent ?? "" };
	const workers = board().filter(p => p.parent === id).map(p => p.name);
	const risks = guard(first, await peer(), old, state, workers, force);
	const kept = pane && await replace(tmux, pane, { ...first, cwd: launchCwd }, env.PI_SESSION_ID, sessionFile);
	if (!kept) await launchPi(launchCwd, { socket, session: sessionFile ?? id, name, tmuxName, env, ...(options.socket ? { run: async (args: string[]) => { await tmux(...args.slice(2)); } } : {}) });
	const pid = await confirm(snapshot, peer, first, { role: saved.role, parent }, state.row?.name, options.timeoutMs ?? WAIT);
	return report(name, id, saved.role, parent, old, pid, risks);
}

function report(name: string, id: string, role: string | undefined, parent: string | undefined, old: number, pid: number, risks: string[]) {
	return `${old ? "Restarted" : "Resumed"} ${name} (${id}, ${role ?? "plain"}, parent ${parent ?? "none"}, pid ${old || "off"} -> ${pid}). ${risks.length ? `Forced: ${risks.join("; ")}. ` : ""}${effects}`;
}
