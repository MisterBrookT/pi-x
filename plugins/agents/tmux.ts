// brook 12-14 (docs/agents.md, build step 3): the hub's own tmux server for subagent sessions. Each subagent is plain pi
// started by launchPi (core/launch.ts, tmux branch) on the `phi-agents` socket, so no Pi session owns it: a parent's
// reload, restart or exit kills none of them. Watch one: `tmux -L phi-agents attach -t <name>`.
import { execFile, spawn } from "node:child_process";
import { launchPi } from "../core/launch.ts";
import { quietly } from "../shared/stale.ts";
import { tmuxServer } from "../shared/tmux-server.ts";

const SOCKET = "phi-agents";

interface Launch { name: string; cwd: string; sessionId: string; title: string; prompt: string; env: Record<string, string> }
export interface Sessions {
	start(l: Launch): Promise<void>;
	/** Live session names, or undefined when tmux could not answer (then nobody counts as gone). */
	list(): Promise<Set<string> | undefined>;
	stop(name: string): Promise<void>;
}

const run = (args: string[]) => new Promise<{ ok: boolean; out: string; err: string }>(done =>
	execFile("tmux", args, { timeout: 5000 }, quietly((e, out, err) => done({ ok: !e, out: String(out ?? ""), err: String(err ?? (e as Error | null)?.message ?? "") }))));

/** tmux on one socket. `launchPi` builds the pi command (`env PHI_REMOTE_AUTOSTART=1 pi --session-id … 'prompt'`); the
 * spawn seam adds the socket, the session name and the env (PHI_AGENT, PHI_RUN, the parent's PI_SESSION_ID). */
export function tmuxSessions(socket = SOCKET): Sessions {
	return {
		async start(l) {
			// launchPi builds the whole tmux command (socket, -f /dev/null, -s name, -e env); the seam only adds a pane size.
			const spawner = (_cmd: string, args: string[]) => new Promise<void>((ok, bad) => {
				const at = args.indexOf("-d") + 1;
				const child = spawn("tmux", [...args.slice(0, at), "-x", "200", "-y", "50", ...args.slice(at)], { stdio: "ignore", env: { ...process.env, SHELL: "/bin/sh" } });
				child.once("error", quietly(bad));
				child.once("exit", quietly(code => code === 0 ? ok() : bad(new Error(`tmux new-session exited ${code}`))));
			});
			await launchPi(l.cwd, "1", { hasOtty: false, spawn: spawner, sessionId: l.sessionId, name: l.title, prompt: l.prompt, socket, tmuxName: l.name, env: l.env });
		},
		async list() {
			const r = await run([...tmuxServer(socket), "list-sessions", "-F", "#{session_name}"]);
			if (r.ok) return new Set(r.out.split("\n").filter(Boolean));
			return /no server running|error connecting|No such file/i.test(r.err) ? new Set() : undefined;
		},
		async stop(name) { await run([...tmuxServer(socket), "kill-session", "-t", `=${name}`]); },
	};
}
