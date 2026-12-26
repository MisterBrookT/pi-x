// pi-x's own copy of the parts it uses from phi's plugins/remote/mac/remote-mac.ts (2026-12-25).
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const remoteSessionsDir = join(homedir(), ".pi/agent/sessions");

export async function sessionFileById(id: string, sessionsDir = remoteSessionsDir): Promise<string | undefined> {
  try { for (const sub of await readdir(sessionsDir)) { if (sub.startsWith(".")) continue; try { const f = (await readdir(join(sessionsDir, sub))).find(n => n.endsWith(`_${id}.jsonl`)); if (f) return join(sessionsDir, sub, f); } catch {} } } catch {}
  return undefined;
}

const HEAD_BYTES = 64 * 1024;
/** The id in a session file's first line. A session file can be over 100 MB, so only its start is read. */
export async function sessionIdOf(file: string): Promise<string | undefined> {
  const h = await open(file).catch(() => undefined);
  if (!h) return undefined;
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const first = JSON.parse(buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0]!) as { type?: string; id?: string };
    return first.type === "session" ? first.id : undefined;
  } catch { return undefined; } finally { await h.close(); }
}
