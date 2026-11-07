import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { knob, knobSet } from "../core/knobs.ts";
import { mirror } from "../../state/index.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Health hours (brook 11-04). Defaults here; ~/.pix/health.json overrides any field. */
export type HealthConfig = { warnAt: string; restFrom: string; restUntil: string; overrideMinutes: number };
export const defaults: HealthConfig = { warnAt: "18:00", restFrom: "20:00", restUntil: "07:00", overrideMinutes: 60 };
export const configPath = join(homedir(), ".pix/health.json");
export const logPath = join(homedir(), ".pix/health-log.jsonl");
export const overridePath = () => join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "health-override.json");

/** Active overrides by session id, so a plugin reload does not re-lock (brook 11-05). Only expiry ends one. */
export type OverrideStore = { load(session: string): number; save(session: string, until: number, reason: string): void };
export function fileOverrides(path = overridePath()): OverrideStore {
  const read = (): Record<string, { until: number; reason: string }> => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return {}; } };
  return {
    load: session => { const u = read()[session]?.until; return typeof u === "number" && Number.isFinite(u) ? u : 0; },
    save: (session, until, reason) => {
      const now = Date.now(), all = Object.fromEntries(Object.entries(read()).filter(([, v]) => v.until > now));
      all[session] = { until, reason };
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all)); renameSync(tmp, path);
      mirror("session", session, "rest", { until: new Date(until).toISOString(), reason }, "health");
    },
  };
}

export function loadConfig(path = configPath): HealthConfig {
  let c: HealthConfig;
  try { c = { ...defaults, ...JSON.parse(readFileSync(path, "utf8")) }; } catch { c = { ...defaults }; }
  // ~/.pix/knobs.json wins where it sets a valid value (one file for brook's timers, 11-06); health.json still works.
  for (const k of ["warnAt", "restFrom", "restUntil", "overrideMinutes"] as const) if (knobSet(`health.${k}`)) (c as any)[k] = knob(`health.${k}`);
  return c;
}
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const nowMins = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Rest window may cross midnight (20:00 to 07:00). Every day, weekends too. */
export function isRest(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d), a = mins(c.restFrom), b = mins(c.restUntil);
  if (isWeekendNight(d, n, b)) return false;
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
/** brook 11-08: weekends are free. Friday and Saturday nights (until the morning after) have no rest block; Sunday night does (Monday is work). */
function isWeekendNight(d: Date, n: number, until: number): boolean {
  const day = n < until ? (d.getDay() + 6) % 7 : d.getDay(); // early hours belong to the night before
  return day === 5 || day === 6;
}
/** Warning time reached today, before rest starts. */
export function isWarnTime(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d);
  if (d.getDay() === 5 || d.getDay() === 6) return false; // brook 11-08: no wrap-up warning Fri/Sat evening
  return n >= mins(c.warnAt) && !isRest(d, c);
}
export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** "override: <reason>" unlocks this session. Reason required. */
export function parseOverride(text: string): string | undefined {
  const m = /^\s*override:\s*(.+)$/is.exec(text);
  return m?.[1].trim() || undefined;
}

/** Hard rule (brook 11-04): during rest ALL of brook's text is blocked, no keyword guess.
 * Passes only: slash commands and agent-to-agent text ([For you ...], [chat ...]). Override is handled before this. */
export function isBlockedText(text: string): boolean {
  const t = text.trim();
  return !(t.startsWith("/") || /^\[(For you|chat )/i.test(t));
}

export function restReply(c: HealthConfig): string {
  return `It's rest time (${c.restFrom} to ${c.restUntil}). Nothing runs until morning; running jobs keep going. To work anyway, type "override: <reason>".`;
}

export function logOverride(entry: Record<string, unknown>, path = logPath) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}
