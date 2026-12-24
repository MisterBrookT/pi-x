// Start Pi as a detached tmux session (brook 12-18: quitting Otty killed every pi, since each was a child of an Otty shell).
// tmux owns the pi; a terminal only attaches. Otty tabs are phi's: this opens none.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";
import { hubTokenPath } from "./hub-address.ts";
import { hubRequest } from "./hub-request.ts";
import { quietly } from "./stale.ts";
import { PHI_TMUX, tmuxServer } from "./tmux-server.ts";

/** Runs one tmux command; rejects when it fails. */
export type RunTmux = (args: string[]) => Promise<void>;
/** `session`: a saved session (file or id) to resume; `sessionId`: the id of a new one. `env` goes in with -e: tmux's own is stale. */
interface PiArgs { session?: string; sessionId?: string; name?: string; prompt?: string }
interface Launch extends PiArgs { socket?: string; tmuxName?: string; env?: Record<string, string>; size?: [columns: number, rows: number]; run?: RunTmux }

/** phi-perf 12-20: Node's default heap sizing let an idle Pi on a long session grow to ~780 MB for a ~135 MB live heap. On the
 *  node command line, not NODE_OPTIONS, so a `node` that Pi runs keeps Node's defaults. phi starts its Pis with the same flags. */
const NODE_FLAGS = "--max-semi-space-size=1 --max-old-space-size=1792";
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The shell command that starts Pi. PHI_REMOTE_AUTOSTART=1: phi's remote control is on from the start, when phi is there. */
export const piCommand = (a: PiArgs): string => [`env PHI_REMOTE_AUTOSTART=1 node ${NODE_FLAGS} "$(command -v pi)"`,
	...(a.session ? ["--session", quote(a.session)] : []), ...(a.sessionId ? ["--session-id", quote(a.sessionId)] : []),
	...(a.name ? ["--name", quote(a.name)] : []), ...(a.prompt ? [quote(a.prompt)] : [])].join(" ");
/** tmux forbids "." and ":" in names. */
const tmuxNameOf = (a: PiArgs) => (a.name || a.sessionId || (a.session ? basename(a.session, ".jsonl") : `pi-${Date.now().toString(36)}`)).replace(/[.:]/g, "_");

// SHELL=/bin/sh: a login fish resets PATH, and pi must see ours. The caller waits for the exit code.
const runTmux: RunTmux = args => new Promise((ok, bad) => {
	const child = spawn("tmux", args, { stdio: "ignore", cwd: homedir(), env: { ...process.env, SHELL: "/bin/sh" } });
	child.once("error", quietly(bad));
	child.once("exit", quietly(code => code === 0 ? ok() : bad(new Error(`tmux exited with ${code}`))));
});
const running = (socket: string) => new Promise<boolean>(done => execFile("tmux", ["-N", ...tmuxServer(socket), "show-options", "-g"], { timeout: 5000 }, quietly(e => { done(!e); })));

/** The tmux server on `socket` is up. With phi, its hub starts it: macOS stops every process a terminal app is responsible for
 *  when that app quits, and a server we start here would be one. With only Pi we start it, with the options phi's hub sets. */
export async function ensureTmuxServer(socket = PHI_TMUX): Promise<void> {
	if (await running(socket)) return;
	if (!existsSync(hubTokenPath)) return runTmux([...tmuxServer(socket), "-f", "/dev/null", "start-server", ";", "set-option", "-g", "exit-empty", "off",
		";", "set-option", "-s", "extended-keys", "on", ";", "set-option", "-s", "extended-keys-format", "csi-u", ";", "set-option", "-s", "terminal-features[9]", "xterm*:extkeys"]);
	const r = await hubRequest("/api/tmux", { token: (await readFile(hubTokenPath, "utf8")).trim(), body: { socket }, timeoutMs: 10_000 });
	if (!r.ok) throw new Error(`phi's hub could not start the ${socket} tmux server (${r.status})`);
}

/** Start Pi in `cwd`. A caller with its own `run` looks after the server itself. */
export async function launchPi(cwd: string, o: Launch): Promise<void> {
	const socket = o.socket ?? PHI_TMUX;
	if (!o.run) await ensureTmuxServer(socket);
	await (o.run ?? runTmux)([...(o.run ? [] : ["-N"]), ...tmuxServer(socket), "-f", "/dev/null", "new-session", "-d", ...(o.size ? ["-x", String(o.size[0]), "-y", String(o.size[1])] : []),
		"-s", o.tmuxName ?? tmuxNameOf(o), "-c", cwd, ...Object.entries(o.env ?? {}).flatMap(([k, v]) => ["-e", `${k}=${v}`]), piCommand(o)]);
}
