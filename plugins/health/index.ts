import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { statusOnce } from "../core/status-once.ts";
import { dropDisplayOnly, ONLY_YOU } from "../core/display-only.ts";
import { dayKey, fileOverrides, isRest, isWarnTime, isBlockedText, loadConfig, logOverride, parseWorkLate, restReply, ONCE_A_DAY, OLD_FORM, WORK_LATE_MINUTES, type HealthConfig, type OverrideStore } from "./rules.ts";

export const MSG = "pix-health";
// Rest/warn rules are by the minute (HH:MM), so check once a minute.
const TICK_MS = 60_000;
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** Status row text (the row above the input, Mac and phone). Empty outside the evening. */
export function healthStatus(d: Date, c: HealthConfig, overrideUntil = 0): string {
  if (overrideUntil > d.getTime()) return `Working late until ${hhmm(new Date(overrideUntil))}`;
  if (isRest(d, c)) return `Rest time until ${c.restUntil}`;
  if (isWarnTime(d, c)) { const [h, m] = c.restFrom.split(":").map(Number), left = Math.max(0, h * 60 + m - d.getHours() * 60 - d.getMinutes()); return `rest in ${left >= 60 ? `${Math.floor(left / 60)}h` : ""}${left % 60}m`; }
  return "";
}

export default function health(pi: ExtensionAPI, opts: { now?: () => Date; config?: () => HealthConfig; log?: (e: Record<string, unknown>) => void; overrides?: OverrideStore } = {}) {
  const now = opts.now ?? (() => new Date()), config = opts.config ?? (() => loadConfig()), log = opts.log ?? logOverride, overrides = opts.overrides ?? fileOverrides();
  const sid = (ctx: any) => String(ctx?.sessionManager?.getSessionId?.() ?? pi.getSessionName?.() ?? "");
  // "brook" while a turn started from his text runs; tool calls in such a turn are blocked once rest begins.
  // Turns woken by other sessions or background jobs (custom messages, never "input") stay "agent" and run.
  let turn: "brook" | "agent" = "agent";
  const statusSet = statusOnce();
  let overrideUntil = 0, warned = "", timer: ReturnType<typeof setInterval> | undefined, ui: ExtensionContext | undefined;
  const say = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  const tick = () => {
    const d = now(), c = config();
    statusSet.set(ui?.ui, MSG, healthStatus(d, c, overrideUntil) || undefined);
    if (isWarnTime(d, c) && warned !== dayKey(d)) { warned = dayKey(d); say(`It's ${c.warnAt}. Time to wrap up: rest starts at ${c.restFrom}.`); }
  };
  pi.on("session_start", (_e, ctx) => {
    ui = ctx;
    statusSet.forget();
    const d = now(), c = config();
    // A reload starts a fresh plugin: pick the session's unexpired override back up.
    try { overrideUntil = Math.max(overrideUntil, overrides.load(sid(ctx))); } catch {}
    // A session opened after 18:00 doesn't get the warning; the status row says it.
    if (isWarnTime(d, c) || isRest(d, c)) warned = dayKey(d);
    tick(); clearInterval(timer); timer = setInterval(tick, TICK_MS); timer.unref?.();
  });
  pi.on("session_shutdown", () => { clearInterval(timer); timer = undefined; });
  pi.on("input", (event, ctx) => {
    const d = now(), c = config(), ask = parseWorkLate(event.text);
    // brook 11-11: the old "override: <reason>" grants nothing; point to "work late".
    if (ask === "old") { say(OLD_FORM); return { action: "handled" as const }; }
    if (ask) {
      // brook 11-11: once per calendar day, on disk so a reload/restart can't reset it. No way around it.
      let used = ""; try { used = overrides.usedOn?.() ?? ""; } catch {}
      if (used === dayKey(d)) { say(ONCE_A_DAY); return { action: "handled" as const }; }
      overrideUntil = d.getTime() + WORK_LATE_MINUTES * 60_000;
      try { overrides.markUsed?.(dayKey(d)); } catch {}
      try { overrides.save(sid(ctx), overrideUntil, "work late"); } catch {}
      log({ session: pi.getSessionName?.() ?? ctx.sessionManager?.getSessionId?.(), reason: "work late", minutes: WORK_LATE_MINUTES, source: event.source });
      statusSet.set(ctx.ui, MSG, healthStatus(d, c, overrideUntil) || undefined);
      say(`Working late for 2 h (until ${hhmm(new Date(overrideUntil))}). That's today's one.`);
      return { action: "handled" as const };
    }
    // brook 11-09: a subagent child's task prompt comes from a session, never from brook typing; rest does not apply.
    if (process.env.PI_SUBAGENT_CHILD) return { action: "continue" as const };
    if (!isBlockedText(event.text)) return { action: "continue" as const };
    // brook 11-10: work late typed in any session counts here too, including sessions already open.
    if (isRest(d, c)) try { overrideUntil = Math.max(overrideUntil, overrides.load(sid(ctx))); } catch {}
    if (!isRest(d, c) || overrideUntil > d.getTime()) { turn = "brook"; return { action: "continue" as const }; }
    say(restReply(c));
    return { action: "handled" as const };
  });
  // brook 11-09: health text is for brook only; no request to the model carries it.
  // brook 11-10: every display-only type (core/display-only.ts) is filtered, not just health.
  pi.on("context", (event: any) => dropDisplayOnly(event.messages));
  // brook 11-10 "why you still know it": compaction summarized them into the summary; strip them before it summarizes.
  pi.on("session_before_compact", (event: any) => {
    const p = event?.preparation; if (!p) return;
    for (const k of ["messagesToSummarize", "turnPrefixMessages"]) if (Array.isArray(p[k])) p[k] = dropDisplayOnly(p[k])?.messages ?? p[k];
  });
  // brook 11-10: on the Mac, an "only you" tag and a muted colour set it apart from text the agent sees.
  pi.registerMessageRenderer?.(MSG, (m: any, _o: any, theme: any) => new Text(`${theme.bg("selectedBg", theme.fg("muted", ` ${ONLY_YOU} `))} ${theme.fg("dim", String(m.content ?? ""))}`, 0, 0));
  pi.on("agent_end", () => { turn = "agent"; });
  // brook 11-08: rest only blocks his own messages. Turns already running, background jobs and chat from other sessions run normally.
  return { tick };
}
