// A test's own tmux server, the only way a test or scratch script may use tmux (lint: no kill-server or -L elsewhere).
// It lives at a full path in a new temp folder and is stopped by that path, before the folder goes.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertTestSocket, tmuxServer } from "../../plugins/shared/tmux-server.ts";
import { guardTmux } from "./tmux-guard.mjs";

guardTmux(); // importing this helper guards the process, whether or not hermetic.mjs did
/** For a child given a hand-made env: what keeps it, too, away from the live server. */
export const tmuxEnv = () => ({ PATH: process.env.PATH, PHI_HERMETIC: process.env.PHI_HERMETIC, PHI_TMUX_SOCKET: process.env.PHI_TMUX_SOCKET });

/** `t` stops the server when the test ends; without it call stop() yourself, never from an exit handler. `name`: the server
 *  product code reaches by that name in this process (a socket beside PHI_TMUX_SOCKET). */
export function testTmux(t, name) {
	const socket = name ? tmuxServer(name)[1] : join(mkdtempSync(join(tmpdir(), "x-")), "s");
	const tmux = (...args) => execFileSync("tmux", ["-S", assertTestSocket(socket), "-f", "/dev/null", ...args], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
	const stop = () => stopTmux(socket);
	t?.after(stop);
	return { socket, tmux, stop };
}
/** Stop the server at this full path and remove its socket file (tmux leaves it). A path that is gone or may be live throws; nothing is sent. */
export function stopTmux(socket) {
	assertTestSocket(socket);
	if (existsSync(socket)) try { execFileSync("tmux", ["-S", socket, "kill-server"], { stdio: "ignore", timeout: 10_000 }); } catch { /* not running */ }
	rmSync(socket, { force: true });
}
