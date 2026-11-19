import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dayList, knob, restHours } from "../core/knobs.ts";
import { mirror } from "../../state/index.ts";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Health hours (brook 11-04). The values live only in ~/.pix/knobs.json (health.warnAt, health.rest, health.lateWorkMinutes; brook 11-09: 'override' is now 'work late'). */
export type HealthConfig = { warnAt: string; restFrom: string; restUntil: string; overrideMinutes: number; restDays?: number[] };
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
  const [restFrom, restUntil] = restHours();
  return { warnAt: knob("health.warnAt"), restFrom, restUntil, overrideMinutes: knob("health.lateWorkMinutes"), restDays: dayList(knob("health.restDays")) };
}
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const nowMins = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** brook 11-09: "no rest rule on weekends". Rest only on health.restDays (default Mon-Fri); a night belongs to the evening it starts. */
const restDay = (day: number, c: HealthConfig) => (c.restDays ?? [1, 2, 3, 4, 5]).includes(day);
/** Rest window may cross midnight (20:00 to 07:00). */
export function isRest(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d), a = mins(c.restFrom), b = mins(c.restUntil);
  const evening = a > b && n < b ? (d.getDay() + 6) % 7 : d.getDay(); // early hours belong to the night before
  if (!restDay(evening, c)) return false;
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
/** Warning time reached today, before rest starts, on a rest day only. */
export function isWarnTime(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d);
  if (!restDay(d.getDay(), c)) return false;
  return n >= mins(c.warnAt) && !isRest(d, c);
}
export const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** brook 11-11: just "work late" (no reason) asks for late time. "override: ..." / "work late: ..." are the old form and grant nothing. */
export function parseWorkLate(text: string): "work late" | "old" | undefined {
  const t = text.trim();
  if (/^work late[.!]?$/i.test(t)) return "work late";
  if (/^(?:work late|override)\s*:/i.test(t)) return "old";
  return undefined;
}
export const OLD_FORM = 'That no longer works. Type "work late" (1 h, type it again for more).';

/** Agent-to-agent text ([4u ...], [chat ...]) and slash commands are not brook typing: they never warn. */
export function isBrookText(text: string): boolean {
  const t = text.trim();
  return !(t.startsWith("/") || /^\[(4u|chat )/i.test(t));
}
/** From warnAt until rest ends next morning, on a rest day. */
export const isEvening = (d: Date, c: HealthConfig) => isWarnTime(d, c) || isRest(d, c);
export const hourKey = (d: Date) => `${dayKey(d)}-${d.getHours()}`;
export const warnText = (d: Date, c: HealthConfig) => `It's ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}, past ${c.warnAt}. Time to wrap up.`;
/** brook 11-19: the warning shows once per clock hour across all sessions; the last warned hour sits next to the override file. */
export type WarnStore = { last(): string; mark(key: string): void };
export function fileWarned(path = overridePath().replace(/\.json$/, "") + "-warned.json"): WarnStore {
  return {
    last: () => { try { return String(JSON.parse(readFileSync(path, "utf8")).hour ?? ""); } catch { return ""; } },
    mark: (hour) => { mkdirSync(dirname(path), { recursive: true }); const tmp = `${path}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ hour })); renameSync(tmp, path); },
  };
}

/** Old refusal text; nothing is refused since brook 11-19. */
export function restReply(c: HealthConfig): string {
  return `It's rest time (${c.restFrom} to ${c.restUntil}). Nothing runs until morning; running jobs keep going. To work anyway, type "work late" (1 h, type it again for more).`;
}

export function logOverride(entry: Record<string, unknown>, path = logPath) {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}
