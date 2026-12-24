import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const SESSION_ARG = /(?:^|\s)--session(?:-id)?\s+(['"]?)([^\s'"\\]+)\1/;
const paneRows = /^(\d+)\s+(.+)$/;

/** Find a live Pi in Phi's tmux (`server`, the host's tmuxServer() arguments) by the session id, independent of the chat board. Plain Pi has no
 *  such tmux server, so no `server` means no duplicate to find. */
export async function livePiPid(sessionId: string | undefined, server?: string[]): Promise<number | undefined> {
	if (!sessionId || !server) return undefined;
	let output: string;
	try { output = (await exec("tmux", ["-N", ...server, "list-panes", "-a", "-F", "#{pane_pid} #{pane_start_command}"], { timeout: 3000 })).stdout; }
	catch { return undefined; }
	for (const line of output.split("\n")) {
		const match = paneRows.exec(line.trim()); if (!match) continue;
		const pid = Number(match[1]), command = match[2];
		const found = SESSION_ARG.exec(command);
		if (!found) continue;
		const token = found[2];
		if (token === sessionId) return pid;
		try {
			const header: string = (await readFile(token, "utf8")).split("\n", 1)[0] ?? "";
			if (JSON.parse(header)?.id === sessionId) return pid;
		} catch {}
	}
	return undefined;
}

export async function requireNoLivePi(sessionId: string | undefined, server?: string[]): Promise<void> {
	const pid = await livePiPid(sessionId, server);
	if (pid) throw new Error(`session ${sessionId} already has a live Pi (pid ${pid}); refusing a duplicate.`);
}
