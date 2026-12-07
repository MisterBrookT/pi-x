import { readConfig } from "../core/config.ts";
import { DAYS } from "../core/config-schema.ts";
import { kvGet, kvSet, logAdd } from "../core/phidb.ts";

/** brook 11-19: one concept, the evening (knobs health.evening, health.days in ~/.phi/config.json "knobs"). Nothing is blocked; it only warns. */
export type HealthConfig = { evening: [string, string]; days?: number[] };
// brook 11-20: no 'work late' override any more (health only warns). State lives in phi.db: the warned hour in kv,
// events in the log table.
export function loadConfig(): HealthConfig {
  const h = readConfig().knobs.health;
  return { evening: [h.evening.from, h.evening.until], days: h.days.map(d => DAYS.indexOf(d)).sort() };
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
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** Agent-to-agent text ([4u ...], [chat ...]) and slash commands are not brook typing: they never warn. */
export function isBrookText(text: string): boolean {
  const t = text.trim();
  return !(t.startsWith("/") || /^\[(4u|chat )/i.test(t));
}
export const hourKey = (d: Date) => `${dayKey(d)}-${d.getHours()}`;
export const warnText = (d: Date) => `It's ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}, evening. Time to wrap up.`;
/** brook 11-19: the warning shows once per clock hour across all sessions; the last warned hour is phi.db kv "health-warned-hour". */
export type WarnStore = { last(): string; mark(key: string): void };
export function dbWarned(): WarnStore {
  return { last: () => String(kvGet("health-warned-hour", "") ?? ""), mark: (hour) => kvSet("health-warned-hour", hour) };
}
export function logHealth(entry: Record<string, unknown>) { logAdd("health", { at: new Date().toISOString(), ...entry }); }
