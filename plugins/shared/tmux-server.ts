// The one place in this repo that says which tmux server a call reaches: every tmux call starts with tmuxServer(...).
// 2026-12-24: a test script's `tmux -L phi-hub kill-server` ran after its TMUX_TMPDIR was deleted; tmux then fell back to
// /tmp/tmux-<uid>/phi-hub, the live server, and 14 sessions stopped. `tmux -S <path>` never falls back.
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/** The server the phi hub starts and Phi's sessions run on. */
export const PHI_TMUX = "phi-hub";

/** Throws unless `path` is a socket path a test may use: absolute, in a folder that exists, not named phi-hub, and not in a
 *  folder where tmux keeps this user's own servers. */
export function assertTestSocket(path: string): string {
	if (!isAbsolute(path)) throw new Error(`tmux guard: "${path}" is not a full socket path`);
	const dir = dirname(path);
	if (!existsSync(dir)) throw new Error(`tmux guard: the socket's folder is gone: ${dir}`);
	const real = existsSync(path) ? realpathSync(path) : join(realpathSync(dir), basename(path));
	if (basename(real) === PHI_TMUX || /^tmux-\d+$/.test(basename(dirname(real)))) throw new Error(`tmux guard: ${real} may be a live tmux server; a test may not use it`);
	return path;
}

/** The arguments that pick the server: `-L <name>` normally. With PHI_TMUX_SOCKET (a full path) it is `-S <path>`, and any
 *  other name is a socket beside it. In a test process (PHI_HERMETIC, set by tests/helpers/hermetic.mjs) an unset
 *  PHI_TMUX_SOCKET is an error, never the live server. */
export function tmuxServer(name: string = PHI_TMUX, env: NodeJS.ProcessEnv = process.env): string[] {
	const test = !!env.PHI_HERMETIC, set = env.PHI_TMUX_SOCKET;
	if (!isAbsolute(name) && !set) {
		if (test) throw new Error("tmux guard: PHI_TMUX_SOCKET is not set in a test process; refusing to use the live tmux server");
		return ["-L", name];
	}
	const path = isAbsolute(name) ? name : name === PHI_TMUX ? set! : join(dirname(set!), name);
	return ["-S", test ? assertTestSocket(path) : path];
}
