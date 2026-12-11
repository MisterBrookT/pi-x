// Cache watch (brook 11-09): records when a session's system prompt or tool list changes mid-session, because each
// change rewrites the prompt cache. A watch, never a gate: it reads the outgoing request and never changes or blocks it.
// The daily check is scripts/cache-watch.mjs (svkit service `cache-watch`); it writes the one line the footer shows.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { kvGet, kvSet, logAdd, logRead } from "../core/phidb.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const home = () => process.env.PHI_HOME ?? join(homedir(), ".phi");
// brook 11-20: code-written, so in phi.db: log kind "cache-event" ({"type":"prompt-changed"|"prefix-miss",...}) and
// kv "cache-daily" ({"YYYY-MM-DD": {"<session id>": {"name","cacheRead","cacheWrite"}}}, last 14 days).
// `h` = the Phi home (tests pass their own).
/** The daily check's one line; absent when every session is fine. */
const cacheLinePath = () => join(home(), "cache-watch.txt");

/** @public used by tests via jiti */
export const dayOf = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const hash = (v: unknown) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v ?? null)).digest("hex").slice(0, 16);

/** The prompt text and tool list a provider payload carries (Anthropic `system`, OpenAI `instructions` or system messages). */
function promptOf(payload: any): { system: string; tools: unknown } {
  const text = (s: any): string => typeof s === "string" ? s : Array.isArray(s) ? s.map(x => typeof x === "string" ? x : x?.text ?? x?.content ?? "").map(text).join("\n") : "";
  let system = text(payload?.system) || text(payload?.instructions);
  if (!system) for (const m of [...(payload?.messages ?? []), ...(Array.isArray(payload?.input) ? payload.input : [])]) if (m?.role === "system" || m?.role === "developer") system += text(m.content) + "\n";
  return { system, tools: payload?.tools ?? [] };
}
/** Section hashes keyed by '## ' heading; text before the first heading is "(top)". */
function sectionHashes(system: string): Record<string, string> {
  const out: Record<string, string> = {}; let name = "(top)", buf: string[] = [];
  const flush = () => { if (buf.length || name !== "(top)") out[name] = (out[name] ? out[name] : "") + hash(buf.join("\n")); };
  for (const line of system.split("\n")) { if (line.startsWith("## ")) { flush(); name = line.slice(3).trim(); buf = []; } else buf.push(line); }
  flush();
  return out;
}
export interface Snapshot { sections: Record<string, string>; tools: string }
/** @public used by tests via jiti */
export const snapshot = (payload: any): Snapshot => { const p = promptOf(payload); return { sections: sectionHashes(p.system), tools: hash(p.tools) }; };
/** Changed heading names, plus "tools" when the tool list changed. Empty when nothing changed. */
function changedParts(a: Snapshot, b: Snapshot): string[] {
  const names = [...new Set([...Object.keys(a.sections), ...Object.keys(b.sections)])].filter(k => a.sections[k] !== b.sections[k]);
  return a.tools !== b.tools ? [...names, "tools"] : names;
}

export interface PromptChanged { type: "prompt-changed"; time: string; session: string; name: string; sections: string[]; cacheRead: number; cacheWrite: number }
export function appendEvent(e: PromptChanged, h = home()) { logAdd("cache-event", e, Date.parse(e.time) || Date.now(), h); }
export const cacheEvents = (h = home()): PromptChanged[] => logRead("cache-event", 0, h).map(r => r.data);
export const cacheDaily = (h = home()): Record<string, Record<string, { name: string; cacheRead: number; cacheWrite: number }>> => kvGet("cache-daily", {}, h) ?? {};
function addDaily(day: string, session: string, name: string, read: number, write: number, h = home()) {
  const all: any = cacheDaily(h);
  const s = (all[day] ??= {})[session] ??= { name, cacheRead: 0, cacheWrite: 0 };
  s.name = name; s.cacheRead += read; s.cacheWrite += write;
  for (const d of Object.keys(all).sort().slice(0, -14)) delete all[d];
  kvSet("cache-daily", all, h);
}
/** The daily check's line when it is under two days old, else "". */
export function readCacheLine(path = cacheLinePath(), now = Date.now()): string {
  try { if (now - statSync(path).mtimeMs > 48 * 3600_000) return ""; return readFileSync(path, "utf8").trim(); } catch { return ""; }
}

/** Calls in a row reading only about the system prompt before the watch alerts. */
const CACHE_MISS_RUN = 3;
/** Hooks the watch onto a Pi extension. Recording failures are swallowed; handlers never return a value. */
export function registerCacheWatch(pi: any, opts: { now?: () => number; home?: string; line?: string } = {}) {
  const now = opts.now ?? Date.now;
  let prev: Snapshot | undefined, pending: string[] | undefined, floorRun = 0, floor = Infinity, alerted = false;
  const reset = () => { prev = undefined; pending = undefined; floorRun = 0; floor = Infinity; alerted = false; };
  pi.on("session_start", reset);
  pi.on("session_compact", reset);
  pi.on("before_provider_request", (e: any) => {
    try { const s = snapshot(e?.payload); const diff = prev ? changedParts(prev, s) : []; prev = s; if (diff.length) pending = diff; } catch {}
  });
  pi.on("turn_end", (e: any, ctx: any) => {
    try {
      const m = e?.message; if (m?.role !== "assistant") return;
      const t = now(), session = String(ctx?.sessionManager?.getSessionId?.() ?? "unknown"), name = String(pi.getSessionName?.() ?? session);
      const read = Number(m.usage?.cacheRead ?? 0) || 0, write = Number(m.usage?.cacheWrite ?? 0) || 0;
      if (pending) appendEvent({ type: "prompt-changed", time: new Date(t).toISOString(), session, name, sections: pending, cacheRead: read, cacheWrite: write }, opts.home);
      pending = undefined;
      addDaily(dayOf(t), session, name, read, write, opts.home);
      // brook 11-09 ("check if cache is still bad"): reads stuck at about the system-prompt size while writes stay big
      // means every call misses the conversation prefix (a per-request tail held the breakpoint). 3 such calls in a row:
      // one event and the footer line now, not at the daily check.
      if (read > 0) floor = Math.min(floor, read);
      const stuck = read > 0 && read <= floor * 1.2 && write > Math.max(20_000, read * 2);
      floorRun = stuck ? floorRun + 1 : 0;
      if (floorRun >= CACHE_MISS_RUN && !alerted) {
        alerted = true;
        appendEvent({ type: "prefix-miss", time: new Date(t).toISOString(), session, name, sections: [], cacheRead: read, cacheWrite: write } as any, opts.home);
        try { mkdirSync(dirname(opts.line ?? cacheLinePath()), { recursive: true }); writeFileSync(opts.line ?? cacheLinePath(), `cache: ${name} reads only the system prompt (${floorRun} calls, writes ${Math.round(write / 1000)}K each)\n`); } catch {}
      }
      if (!stuck) alerted = false;
    } catch {}
  });
}
