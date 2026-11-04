import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Health hours (brook 11-04). Defaults here; ~/.pix/health.json overrides any field. */
export type HealthConfig = { warnAt: string; restFrom: string; restUntil: string; overrideMinutes: number };
export const defaults: HealthConfig = { warnAt: "18:00", restFrom: "20:00", restUntil: "07:00", overrideMinutes: 60 };
export const configPath = join(homedir(), ".pix/health.json");
export const logPath = join(homedir(), ".pix/health-log.jsonl");

export function loadConfig(path = configPath): HealthConfig {
  try { return { ...defaults, ...JSON.parse(readFileSync(path, "utf8")) }; } catch { return { ...defaults }; }
}
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const nowMins = (d: Date) => d.getHours() * 60 + d.getMinutes();

/** Rest window may cross midnight (20:00 to 07:00). Every day, weekends too. */
export function isRest(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d), a = mins(c.restFrom), b = mins(c.restUntil);
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
/** Warning time reached today, before rest starts. */
export function isWarnTime(d: Date, c: HealthConfig): boolean {
  const n = nowMins(d);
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
