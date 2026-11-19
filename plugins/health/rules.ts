import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dayList, knob, eveningHours } from "../core/knobs.ts";
import { mirror } from "../../state/index.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** brook 11-19: one concept, the evening (knobs health.evening, health.days in ~/.pix/knobs.json). Nothing is blocked; it only warns. */
export type HealthConfig = { evening: [string, string]; days?: number[] };
export const logPath = join(homedir(), ".pix/health-log.jsonl");
export const overridePath = () => join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "health-override.json");

/** Active overrides, kept on disk so a reload does not re-lock (brook 11-05); any live one unlocks every session (brook 11-10). Only expiry ends one. */
export type OverrideStore = { load(session: string): number; save(session: string, until: number, reason: string): void; path?: string; usedOn?(): string; markUsed?(day: string): void };
/** brook 11-12: 'work late' gives 1 h, any number of times (was once a day, 2 h). The day it was last used sits next to the override file. */
export const WORK_LATE_MINUTES = 60;
export function fileOverrides(path = overridePath()): OverrideStore {
  const dayPath = path.replace(/\.json$/, "") + "-day.json";
  const read = (): Record<string, { until: number; reason: string }> => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return {}; } };
  return {
    path,
    usedOn: () => { try { return String(JSON.parse(readFileSync(dayPath, "utf8")).day ?? ""); } catch { return ""; } },
    markUsed: (day) => { mkdirSync(dirname(dayPath), { recursive: true }); const tmp = `${dayPath}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ day })); renameSync(tmp, dayPath); },
    // brook 11-10: work late is brook's choice, not one session's; the latest live until counts for every session.
    load: () => Math.max(0, ...Object.values(read()).map(v => v?.until).filter((u): u is number => typeof u === "number" && Number.isFinite(u))),
    save: (session, until, reason) => {
      const now = Date.now(), all = Object.fromEntries(Object.entries(read()).filter(([, v]) => v.until > now));
      all[session] = { until, reason };
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(all)); renameSync(tmp, path);
      mirror("session", session, "rest", { until: new Date(until).toISOString(), reason }, "health");
    },
  };
}

export function loadConfig(): HealthConfig {
  return { evening: eveningHours(), days: dayList(knob("health.days")) };
}
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };

/** From..until, may cross midnight (18:00-07:00), only on health.days (default Mon-Fri; brook 11-09 "no rule on weekends").
 * Early hours belong to the evening they started. */
export function isEvening(d: Date, c: HealthConfig): boolean {
  const n = d.getHours() * 60 + d.getMinutes(), a = mins(c.evening[0]), b = mins(c.evening[1]);
  const start = a > b && n < b ? (d.getDay() + 6) % 7 : d.getDay();
  if (!(c.days ?? [1, 2, 3, 4, 5]).includes(start)) return false;
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** brook 11-11: just "work late" (no reason) silences the evening note for 1 h. Nothing is blocked, so nothing else needs a form. */
export function parseWorkLate(text: string): "work late" | undefined {
  return /^work late[.!]?$/i.test(text.trim()) ? "work late" : undefined;
}

/** Agent-to-agent text ([4u ...], [chat ...]) and slash commands are not brook typing: they never warn. */
export function isBrookText(text: string): boolean {
  const t = text.trim();
  return !(t.startsWith("/") || /^\[(4u|chat )/i.test(t));
}
export const hourKey = (d: Date) => `${dayKey(d)}-${d.getHours()}`;
export const warnText = (d: Date) => `It's ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}, evening. Time to wrap up.`;
/** brook 11-19: the warning shows once per clock hour across all sessions; the last warned hour sits next to the override file. */
export type WarnStore = { last(): string; mark(key: string): void };
export function fileWarned(path = overridePath().replace(/\.json$/, "") + "-warned.json"): WarnStore {
  return {
    last: () => { try { return String(JSON.parse(readFileSync(path, "utf8")).hour ?? ""); } catch { return ""; } },
    mark: (hour) => { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ hour })); renameSync(tmp, path); },
  };
}

export function logOverride(entry: Record<string, unknown>, path = logPath) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}
