// brook 11-08: when a Pi exits (/quit, crash), its Otty tab goes too, so the sidebar shows only live Pis.
// History stays in Resume. Two paths: a clean quit closes its own pane; the hub sweep closes panes a Pi left behind.
import { spawn } from "node:child_process";

/** After a clean quit: close this pane a moment later, detached, so Pi finishes writing first. */
export function closeOwnPaneLater(paneId = process.env.OTTY_PANE_ID, cli = "otty", run = (cmd: string, args: string[]) => { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); }) {
	if (!paneId || !/^p_[\w]+$/.test(paneId)) return false;
	run("/bin/sh", ["-c", `sleep 1; ${cli} pane close ${paneId} --force -y >/dev/null 2>&1`]);
	return true;
}

/** Pi's own last lines: its resume hint, its crash note (4u 11-13: a crashed Pi's tab stayed open), or its footer (token/cost row, model chain). */
const PI_TAIL = /To resume this session: pi\b|To report this crash: run `pi -r`|\((?:phi|pi)-auto\)|^↑[\d.]+[kM]? ↓[\d.]+[kM]? .*\$[\d.]+ /m;
/** A pane a Pi left behind: no agent runs in it and its last lines are Pi's (the shell prompt follows). */
export function deadPiPane(p: { agent?: string }, capture: string): boolean {
	if (p.agent) return false;
	const tail = capture.split("\n").filter(l => l.trim()).slice(-6).join("\n");
	return PI_TAIL.test(tail);
}
