// The two background jobs whose stop nothing told (tools 2026-12-26): the 4u daemon and msgsync, which brings 4u its WeChat
// messages. An alert's text holds no age or count: a changed text is a new alert (chat/alert.ts).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { quietly } from "../shared/stale.ts";

type Answer = { fail?: string; skip?: boolean };
// After a wake msgsync gets two runs (one every 15 min), as the first can fail before the network is back.
const HOUR_MS = 3_600_000, AFTER_WAKE_MS = 45 * 60_000, LIMIT_MS = 60_000;

/** `tick`: the start of the last finished round (foryou.db meta). Late = 3 rounds, at least an hour. */
export function checkDaemon(o: { tick: string | undefined; everyMs: number; wokeAt: number }, now = Date.now()): Answer {
	const at = Date.parse(o.tick ?? ""), late = Math.max(HOUR_MS, 3 * o.everyMs);
	if (!Number.isFinite(at)) return { skip: true };
	if (now - at <= late) return {};
	if (now - o.wokeAt <= late) return { skip: true };
	return { fail: "the 4u daemon has finished no round for over an hour, so 4u gets nothing new; see ~/.phi/proactive/daemon.log" };
}

/** msgsync's own `check` exits 1 on a sync older than 90 min or a backup older than 48 h, and prints a FAIL line for each. */
export async function checkMsgsync(o: { wokeAt: number; home?: string; limitMs?: number }, now = Date.now()): Promise<Answer> {
	const home = o.home ?? homedir(), script = join(home, "workspace/msgsync/msgsync.py");
	if (!existsSync(script)) return existsSync(join(home, "data/msg/msg.db")) ? { fail: `msgsync is missing (${script}), so no new WeChat or Feishu messages are saved` } : { skip: true };
	const r = await new Promise<{ ok: boolean; out: string }>(done => {
		execFile("python3", [script, "check"], { timeout: o.limitMs ?? LIMIT_MS, killSignal: "SIGKILL", encoding: "utf8" }, quietly((e: Error | null, out: string) => done({ ok: !e, out })));
	});
	if (r.ok) return {};
	if (now - o.wokeAt <= AFTER_WAKE_MS) return { skip: true };
	const bad = [...r.out.matchAll(/^(\S+)\s+FAIL\b/gm)].map(m => m[1]);
	return { fail: bad.length ? `msgsync is late or failing: ${bad.join(", ")}; run: python3 ${script} check` : `msgsync's check did not run; run: python3 ${script} check` };
}
