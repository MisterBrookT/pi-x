// brook 12-14 (docs/agents.md, build step 3): the hub's own tmux server for subagent sessions. Each subagent is plain pi
// started by launchPi (core/launch.ts, tmux branch) on the `phi-agents` socket, so no Pi session owns it: a parent's
// reload, restart or exit kills none of them. Watch one: `tmux -L phi-agents attach -t <name>`.
import { execFile, spawn } from "node:child_process";
import { launchPi } from "../core/launch.ts";
import { quietly } from "../core/stale.ts";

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
			const spawner = (_cmd: string, args: string[]) => new Promise<void>((ok, bad) => {
				// args = ["new-session", "-d", "-c", dir, piCommand]
				const env = Object.entries(l.env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
				// /bin/sh and no user tmux config: the hub's PATH and env reach pi unchanged (a login fish would reset PATH).
				const child = spawn("tmux", ["-L", socket, "-f", "/dev/null", "new-session", "-d", "-s", l.name, "-x", "200", "-y", "50", ...env, ...args.slice(2)], { stdio: "ignore", env: { ...process.env, SHELL: "/bin/sh" } });
				child.once("error", quietly(bad));
				child.once("exit", quietly(code => code === 0 ? ok() : bad(new Error(`tmux new-session exited ${code}`))));
			});
			await launchPi(l.cwd, "1", { hasOtty: false, spawn: spawner, sessionId: l.sessionId, name: l.title, prompt: l.prompt });
		},
		async list() {
			const r = await run(["-L", socket, "list-sessions", "-F", "#{session_name}"]);
			if (r.ok) return new Set(r.out.split("\n").filter(Boolean));
			return /no server running|error connecting|No such file/i.test(r.err) ? new Set() : undefined;
		},
		async stop(name) { await run(["-L", socket, "kill-session", "-t", `=${name}`]); },
	};
}
