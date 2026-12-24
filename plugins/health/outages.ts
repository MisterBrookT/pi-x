import { kvGet, kvSet } from "../shared/phidb.ts";
import type { BuildAlert } from "./builds.ts";

const KEY = "session-outages";
const TEN_MINUTES = 10 * 60_000;
export type SessionHealth = { id: string; name: string; role?: string; parent?: string; busy?: boolean; lastReply?: number; replyFailed?: boolean };

export async function scanOutages(o: { sessions: SessionHealth[]; now?: number; notify: (a: BuildAlert) => Promise<void> }): Promise<void> {
 const now = o.now ?? Date.now(), prior = kvGet<Record<string, number>>(KEY, {}), next: Record<string, number> = {};
 for (const s of o.sessions) {
  if (!((s.role === "desk" || s.role === "meta") && s.replyFailed && (!s.lastReply || now - s.lastReply >= TEN_MINUTES))) continue;
  const since = prior[s.id] ?? now;
  next[s.id] = since;
  if (!(s.id in prior)) await o.notify({ repo: "sessions", owner: s.id, kind: "reply-outage", text: `${s.name} has failed to answer for 10 minutes` });
 }
 kvSet(KEY, next);
}
