// brook 11-08: when a Pi exits (/quit, crash), its Otty tab goes too, so the sidebar shows only live Pis.
// History stays in Resume. Two paths: a clean quit closes its own pane; the hub sweep closes panes a Pi left behind.
import { spawn } from "node:child_process";

/** After a clean quit: close this pane a moment later, detached, so Pi finishes writing first. */
export function closeOwnPaneLater(paneId = process.env.OTTY_PANE_ID, cli = "otty", run = (cmd: string, args: string[]) => { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); }) {
	if (!paneId || !/^p_[\w]+$/.test(paneId)) return false;
	run("/bin/sh", ["-c", `sleep 1; ${cli} pane close ${paneId} --force -y >/dev/null 2>&1`]);
	return true;
}

