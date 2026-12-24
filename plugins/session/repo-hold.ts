import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
export const SESSION_ARG = /(?:^|\s)--session(?:-id)?\s+(['"]?)([^\s'"\\]+)\1/;
const exec = promisify(execFile);
export async function keyForCwd(cwd: string): Promise<string> {
 let dir: string; try { dir = await realpath(cwd); } catch { dir = resolve(cwd); }
 try { const common = (await exec("git", ["-C", dir, "rev-parse", "--git-common-dir"])).stdout.trim(); return await realpath(dirname(resolve(dir, common))); }
 catch { return dir; }
}
export function holderOf(rows: Array<{pid:number;cwd:string;sessionId:string;name:string}>, key:string, self:{pid?:number;sessionId?:string}) {
 return rows.find(r => r.cwd === key && r.pid !== self.pid && r.sessionId !== self.sessionId);
}
export function parsePane(line: string): { pid: number; cwd: string; sessionId: string; name: string } | undefined {
 const m = /^(\d+) (.*?) (.*)$/.exec(line); const a = m && SESSION_ARG.exec(m[3]);
 if (!m || !a) return undefined;
 const token = a[2]; return { pid: Number(m[1]), cwd: m[2], sessionId: token, name: token };
}
export function shouldCheckStartup(e:{reason?:string;fresh?:boolean;restarting?:boolean}) { return e.reason === "startup" && e.fresh === true && !e.restarting; }
export async function liveHolderFor(key: string, self: { pid?: number; sessionId?: string }, server?: string[]) { const rows = await livePis(server); for (const row of rows) row.cwd = await keyForCwd(row.cwd); return holderOf(rows, key, self); }
/** The live Pis on Phi's tmux server (`server`, the host's tmuxServer() arguments). Plain Pi has none: no server, no other holder. */
async function livePis(server?: string[]) {
 if (!server) return [];
 let output = "";
 try { output = (await exec("tmux", ["-N", ...server, "list-panes", "-a", "-F", "#{pane_pid} #{pane_current_path} #{pane_start_command}"])).stdout; } catch { return []; }
 return output.split("\n").flatMap(line => { const row = parsePane(line); return row ? [row] : []; });
}
export default function repoHold(pi: ExtensionAPI, server: () => string[] | undefined = () => undefined) {
 pi.on("session_start", async (event, ctx) => {
  if (process.env.PI_SUBAGENT_CHILD || process.env.PHI_RESTARTING || !shouldCheckStartup({reason:event.reason, fresh:ctx.sessionManager.getEntries().length===0})) return;
  const key=await keyForCwd(ctx.cwd), self={pid:process.pid,sessionId:ctx.sessionManager.getSessionId()};
  const rows=await livePis(server());
  for (const row of rows) row.cwd=await keyForCwd(row.cwd);
  const holder=holderOf(rows,key,self);
  if (holder) { ctx.ui.notify(`repo ${key} is held by ${holder.name} (${holder.sessionId}); give it the task or a worker`, "error"); ctx.shutdown(); }
 });
}
