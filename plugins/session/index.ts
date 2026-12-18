// brook 12-17: the `session` tool starts a long-lived Pi session the way it was done by hand: tmux on brook's own tmux
// server, PHI_AGENT=<role>, `pi --name <name>`, the brief as the first prompt. Parent: the starter; a desk has none; a
// meta goes under the desk. Each started session is open on the check clock until it sends this session a chat
// message starting with "done:" or leaves the board.
import { spawn as nodeSpawn } from "node:child_process";
import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { launchPi, type Spawner } from "../core/launch.ts";
import { sessionEntries } from "../core/session-cache.ts";
import { quietly } from "../core/stale.ts";
import { sharedClock } from "../shared/check-clock.ts";

type Role = "plain" | "meta" | "desk";
export interface Started { name: string; role: Role; cwd: string; id: string; at: number; done?: boolean; gone?: boolean; seen?: boolean }
type BoardRow = { name: string; session?: string; cwd?: string };
export interface SessionDeps {
	/** Runs the built command (tmux new-session ...). */
	spawn?: Spawner;
	/** Live board rows (the chat plugin's board). */
	board?: () => BoardRow[];
	/** The desk session id, if any (the agents plugin's desk). */
	desk?: () => string | undefined;
	now?: () => number;
}

const STARTED = "phi-session-started", DONE = "phi-session-done";
/** A session not on the board this long after its start counts as stopped. */
const JOIN_GRACE_MS = 3 * 60_000;
const M = 60_000;

/** tmux on brook's default server; env goes in with -e (it overrides tmux's global env, which can hold a stale PI_SESSION_ID). */
const tmuxSpawn: Spawner = (cmd, args) => new Promise<void>((ok, bad) => {
	const child = nodeSpawn(cmd, args, { stdio: "ignore" });
	child.once("error", quietly(bad));
	child.once("exit", quietly(code => code === 0 ? ok() : bad(new Error(`tmux new-session exited ${code}`))));
});

/**
 * The folder rule (brook 12-17): a sub-session's folder sits inside its lead's folder (the same folder counts). A desk has
 * no lead. The only exceptions, by folder and lead name:
 */
export const FOLDER_EXCEPTIONS: readonly { cwd: string; lead: string }[] = [
	{ cwd: "~/workspace/hub", lead: "tools" },
	{ cwd: "~/workspace/mango/kestrel", lead: "ml" },
];
const full = (p: string, home: string) => resolve(p.replace(/^~(?=\/|$)/, home));
const inside = (dir: string, lead: string) => { const r = relative(lead, dir); return r === "" || (!r.startsWith("..") && !r.startsWith("/")); };
/** Why `cwd` may not sit under `lead`, or undefined when it may. */
export function folderProblem(cwd: string, lead: { name: string; cwd?: string } | undefined, name: string, home = homedir()): string | undefined {
	if (!lead?.cwd) return undefined;
	const dir = full(cwd, home), top = full(lead.cwd, home);
	if (inside(dir, top)) return undefined;
	if (FOLDER_EXCEPTIONS.some(x => full(x.cwd, home) === dir && x.lead === lead.name)) return undefined;
	return `${cwd} is outside ${lead.name}'s folder ${lead.cwd}: a session sits inside its lead's folder. Use ${top}/${name} (or another folder inside ${top}).`;
}

/** The env a started session gets: its role, and its parent (none for a desk, the desk for a meta, else the starter). */
export function sessionEnv(role: Role, starter: string | undefined, desk: string | undefined): Record<string, string> {
	const parent = role === "desk" ? "" : role === "meta" ? (desk ?? "") : (starter ?? "");
	return { ...(role === "plain" ? {} : { PHI_AGENT: role }), PI_SESSION_ID: parent };
}

export default function sessionExtension(pi: ExtensionAPI, deps: SessionDeps = {}) {
	const now = deps.now ?? Date.now;
	let chat: { board: () => BoardRow[] } | undefined, agents: { deskNow: () => string | undefined } | undefined;
	const board = () => deps.board?.() ?? chat?.board() ?? [];
	const desk = () => deps.desk ? deps.desk() : agents?.deskNow();
	const started = new Map<string, Started>();
	let me: string | undefined, myCwd: string | undefined;
	const checks = sharedClock(pi);

	const refresh = () => {
		const live = new Set(board().map(p => p.name));
		for (const s of started.values()) {
			if (s.done || s.gone) continue;
			if (live.has(s.name)) s.seen = true;
			else if (s.seen || now() - s.at > JOIN_GRACE_MS) s.gone = true;
		}
	};
	const open = () => [...started.values()].filter(s => !s.done && !s.gone);
	checks.source("sessions", {
		open: () => { refresh(); return open().length; },
		cover: (t) => { refresh(); return open().map(s => `Session ${s.name} (${s.role}, ${s.cwd}): started ${Math.round((t - s.at) / M)} min ago, no done: yet.`); },
	});

	pi.on("session_start", async (_e, ctx) => {
		me = ctx.sessionManager.getSessionId(); myCwd = ctx.cwd;
		started.clear();
		for (const e of sessionEntries(ctx) as { type: string; customType?: string; data?: Partial<Started> }[]) {
			const name = e.type === "custom" ? e.data?.name : undefined;
			if (!name) continue;
			if (e.customType === STARTED) started.set(name, { ...(e.data as Started) });
			const s = started.get(name);
			if (e.customType === DONE && s) s.done = true;
		}
		// Lazy imports: a plugin imports only itself and core/ statically.
		if (!deps.board) chat = await import("../chat/chat.ts").catch(() => undefined);
		if (!deps.desk) agents = await import("../agents/desk.ts").catch(() => undefined);
		checks.arm();
	});
	// A chat message from a started session that starts with "done:" closes it on the clock.
	pi.on("message_end", (e) => {
		const m = e.message as { role?: string; customType?: string; details?: { from?: string; text?: string } };
		if (m?.role !== "custom" || m.customType !== "phi-chat") return;
		const s = m.details?.from ? started.get(m.details.from) : undefined;
		if (!s || s.done || !/^\s*done:/i.test(m.details?.text ?? "")) return;
		s.done = true;
		pi.appendEntry(DONE, { name: s.name });
		checks.arm();
	});

	/** The lead a new session goes under: none for a desk, the desk for a meta, else this session. */
	const leadOf = (role: Role, deskId: string | undefined) => {
		if (role === "desk") return undefined;
		const rows = board(), by = (id: string | undefined) => rows.find(p => p.session && p.session === id);
		return role === "meta" ? by(deskId) : { name: by(me)?.name ?? "this session", cwd: myCwd };
	};
	const text = (t: string, details: object = {}) => ({ content: [{ type: "text" as const, text: t }], details });
	pi.registerTool({
		name: "session",
		label: "Session",
		description: "Start a long-lived Pi session in tmux, or list the ones this session started. start: name (its board name), cwd, role (plain | meta | desk), brief (its first prompt). Its parent is this session; a desk has none; a meta goes under the desk. A live name is refused, and so is a cwd outside its lead's folder (the starter's; a meta's is the desk's). Each started session is open on the check clock until it sends you a chat message starting with \"done:\" or stops.",
		promptSnippet: "Start a long-lived Pi session (tmux, a role, a brief)",
		parameters: Type.Object({
			action: StringEnum(["start", "list"] as const),
			name: Type.Optional(Type.String({ minLength: 1, maxLength: 40, description: "start: the board name." })),
			cwd: Type.Optional(Type.String({ description: "start: its working directory." })),
			role: Type.Optional(StringEnum(["plain", "meta", "desk"] as const)),
			brief: Type.Optional(Type.String({ description: "start: the first prompt." })),
		}),
		async execute(_id, params) {
			if (params.action === "list") {
				refresh();
				const rows = [...started.values()].map(s => `${s.name} (${s.role}, ${s.cwd}): ${s.done ? "done" : s.gone ? "stopped" : "live"}`);
				return text(rows.join("\n") || "No sessions started from here.");
			}
			const name = params.name?.trim(), cwd = params.cwd?.trim(), role: Role = (params.role as Role | undefined) ?? "plain";
			if (!name || !cwd || !params.brief?.trim()) throw new Error("start needs name, cwd and brief.");
			if (!/^[a-z0-9._-]+$/.test(name)) throw new Error("name: lowercase letters, digits, . _ - only.");
			if (board().some(p => p.name === name)) throw new Error(`A live session is already named ${name}.`);
			const id = randomUUID(), deskId = desk(), env = sessionEnv(role, me, deskId);
			const bad = folderProblem(cwd, leadOf(role, deskId), name);
			if (bad) throw new Error(bad);
			const spawn = deps.spawn ?? tmuxSpawn;
			const spawner: Spawner = (cmd, args) => spawn(cmd, ["new-session", "-d", "-s", name, ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]), ...args.slice(2)]);
			await launchPi(cwd, "1", { hasOtty: false, spawn: spawner, sessionId: id, name, prompt: params.brief });
			const s: Started = { name, role, cwd, id, at: now() };
			started.set(name, s);
			pi.appendEntry(STARTED, s);
			checks.arm();
			return text(`Started ${name} (${role}) in tmux: tmux attach -t ${name}. It is open on the check clock until it sends you "done: ..." or stops.`, { name, role, id });
		},
	});
}
