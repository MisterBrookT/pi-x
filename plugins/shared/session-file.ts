// pi-x's own copy of the parts it uses from phi's plugins/remote/mac/remote-mac.ts (2026-12-25).
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const remoteSessionsDir = join(homedir(), ".pi/agent/sessions");

export async function sessionFileById(id: string, sessionsDir = remoteSessionsDir): Promise<string | undefined> {
  try { for (const sub of await readdir(sessionsDir)) { if (sub.startsWith(".")) continue; try { const f = (await readdir(join(sessionsDir, sub))).find(n => n.endsWith(`_${id}.jsonl`)); if (f) return join(sessionsDir, sub, f); } catch {} } } catch {}
  return undefined;
}
