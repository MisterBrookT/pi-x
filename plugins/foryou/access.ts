/**
 * Guard for apps whose data macOS can seal (WeChat, DingTalk): a locked Mac or an unanswered privacy prompt
 * makes every read hang. Probe first, in a child that is killed after a few seconds, and skip the source with a
 * clear reason instead of hanging and leaving readers behind. Also clean up reader daemons that piled up.
 */
import { execFile } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const appData: Record<string, string> = {
	wechat: join(homedir(), "Library/Containers/com.tencent.xinWeChat/Data/Documents"),
	dingtalk: join(homedir(), "Library/Containers/5ZSL2CJU2T.com.dingtalk.mac/Data"),
};

export type Access = "ok" | "sealed" | "missing" | "no-fda";
export interface ProbeDeps { list?: (dir: string, timeoutMs: number) => Promise<"ok" | "timeout" | "missing">; locked?: () => Promise<boolean>; fda?: (timeoutMs: number) => Promise<boolean> }

const listDir = async (dir: string, timeoutMs: number) => {
	try { await run("/bin/ls", [dir], { timeout: timeoutMs, killSignal: "SIGKILL" }); return "ok" as const; }
	catch (e: any) { return e?.killed || e?.signal ? "timeout" as const : "missing" as const; }
};

/** macOS's own privacy db is readable only with Full Disk Access; checking it never shows the per-app prompt. */
const tccDb = join(homedir(), "Library/Application Support/com.apple.TCC/TCC.db");
export const FDA_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles";
/**
 * brook 12-11: the one Full Disk Access probe. Every read under ~/Library/Containers (WeChat, DingTalk, anything
 * else) calls this first and skips the read when it is false: without FDA, touching another app's container pops
 * "would like to access data from other apps" each time. Opening TCC.db read-only needs FDA and never prompts.
 */
export function hasFullDiskAccess(open: (path: string, flags: string) => number = openSync, close: (fd: number) => void = closeSync): boolean {
	try { close(open(tccDb, "r")); return true; } catch { return false; }
}
const fdaCheck = async (_timeoutMs: number) => hasFullDiskAccess();

/** Can this app's data be read right now? "sealed" = it hangs (locked Mac or a pending macOS prompt). */
export async function probeApp(app: keyof typeof appData | string, d: ProbeDeps = {}, timeoutMs = 6000): Promise<Access> {
	const dir = appData[app];
	if (!dir) return "ok";
	// brook 12-09: without Full Disk Access, touching the app folder pops "would like to access data from other apps"
	// on every restart. Check the grant first and skip the read; askFda opens System Settings once instead.
	if (!await (d.fda ?? fdaCheck)(timeoutMs)) return "no-fda";
	const r = await (d.list ?? listDir)(dir, timeoutMs);
	return r === "ok" ? "ok" : r === "timeout" ? "sealed" : "missing";
}

/** The reason shown in the log and on 4u's health line. */
export function sealedReason(app: string, locked: boolean): string {
	const name = app === "wechat" ? "WeChat" : app === "dingtalk" ? "DingTalk" : app;
	return locked
		? `${name} data is sealed while the Mac is locked; skipped this round`
		// "Allow" on the prompt lasts only until the checker restarts; Full Disk Access is the lasting fix.
		: `${name} data is blocked: Phi Proactive lost Full Disk Access (System Settings → Privacy & Security → Full Disk Access → turn on "Phi Proactive")`;
}

/**
 * wx-cli starts a daemon per failed read; when reads hang they pile up (97 seen). Keep at most one, the newest,
 * and kill any older than maxAgeSec. Returns how many were killed.
 */
export async function reapWxDaemons(maxAgeSec = 900, d: { ps?: () => Promise<string>; kill?: (pid: number) => void } = {}): Promise<number> {
	const ps = d.ps ?? (async () => (await run("/bin/ps", ["-axo", "pid=,etimes=,command="], { maxBuffer: 1 << 22 })).stdout);
	const kill = d.kill ?? ((pid: number) => { try { process.kill(pid, "SIGKILL"); } catch {} });
	const rows = (await ps().catch(() => "")).split("\n").map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
		.map(m => ({ pid: Number(m![1]), age: Number(m![2]), cmd: m![3] })).filter(r => /wx-cli[^ ]*\/bin\/wx(\s|$)/.test(r.cmd));
	rows.sort((a, b) => a.age - b.age);
	const doomed = rows.filter((r, i) => i > 0 || r.age > maxAgeSec);
	for (const r of doomed) kill(r.pid);
	return doomed.length;
}

export interface AskDeps { asked: () => boolean; markAsked: () => void; open: (url: string) => void; addItem: (text: string) => void }
/**
 * brook 12-09: the bundle-id rename dropped Full Disk Access and macOS asked per app on every restart. When the app
 * data is blocked (not locked), open the Full Disk Access pane and add one 4u item, once ever (meta fda_asked).
 * Returns true when it asked now.
 */
export function askFda(blocked: boolean, d: AskDeps): boolean {
	if (!blocked || d.asked()) return false;
	d.open(FDA_SETTINGS);
	d.addItem(`Phi Proactive needs Full Disk Access to read WeChat and DingTalk. Open Settings: ${FDA_SETTINGS} and turn on "Phi Proactive"; reads resume within 30 s.`);
	d.markAsked();
	return true;
}
