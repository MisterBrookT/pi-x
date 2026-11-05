import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dayKey, fileOverrides, isRest, isWarnTime, isBlockedText, loadConfig, logOverride, parseOverride, restReply, type HealthConfig, type OverrideStore } from "./rules.ts";

export const MSG = "pix-health";
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** Status row text (the row above the input, Mac and phone). Empty outside the evening. */
export function healthStatus(d: Date, c: HealthConfig, overrideUntil = 0): string {
  if (overrideUntil > d.getTime()) return `Override until ${hhmm(new Date(overrideUntil))}`;
  if (isRest(d, c)) return `Rest time until ${c.restUntil}`;
  if (isWarnTime(d, c)) return `Wrap up, rest at ${c.restFrom}`;
  return "";
}

export default function health(pi: ExtensionAPI, opts: { now?: () => Date; config?: () => HealthConfig; log?: (e: Record<string, unknown>) => void; overrides?: OverrideStore } = {}) {
  const now = opts.now ?? (() => new Date()), config = opts.config ?? (() => loadConfig()), log = opts.log ?? logOverride, overrides = opts.overrides ?? fileOverrides();
  const sid = (ctx: any) => String(ctx?.sessionManager?.getSessionId?.() ?? pi.getSessionName?.() ?? "");
  // "brook" while a turn started from his text runs; tool calls in such a turn are blocked once rest begins.
  // Turns woken by other sessions or background jobs (custom messages, never "input") stay "agent" and run.
  let turn: "brook" | "agent" = "agent";
  let overrideUntil = 0, warned = "", timer: ReturnType<typeof setInterval> | undefined, ui: ExtensionContext | undefined;
  const say = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  const tick = () => {
    const d = now(), c = config();
    ui?.ui.setStatus(MSG, healthStatus(d, c, overrideUntil) || undefined);
    if (isWarnTime(d, c) && warned !== dayKey(d)) { warned = dayKey(d); say(`It's ${c.warnAt}. Time to wrap up: rest starts at ${c.restFrom}.`); }
  };
  pi.on("session_start", (_e, ctx) => {
    ui = ctx;
    const d = now(), c = config();
    // A reload starts a fresh plugin: pick the session's unexpired override back up.
    try { overrideUntil = Math.max(overrideUntil, overrides.load(sid(ctx))); } catch {}
    // A session opened after 18:00 doesn't get the warning; the status row says it.
    if (isWarnTime(d, c) || isRest(d, c)) warned = dayKey(d);
    tick(); clearInterval(timer); timer = setInterval(tick, 60_000); timer.unref?.();
  });
  pi.on("session_shutdown", () => { clearInterval(timer); timer = undefined; });
  pi.on("input", (event, ctx) => {
    const d = now(), c = config(), reason = parseOverride(event.text);
    if (reason) {
      overrideUntil = d.getTime() + c.overrideMinutes * 60_000;
      try { overrides.save(sid(ctx), overrideUntil, reason); } catch {}
      log({ session: pi.getSessionName?.() ?? ctx.sessionManager?.getSessionId?.(), reason, minutes: c.overrideMinutes, source: event.source });
      ctx.ui.setStatus(MSG, healthStatus(d, c, overrideUntil));
      say(`Override on for ${c.overrideMinutes} min (until ${hhmm(new Date(overrideUntil))}). Logged.`);
      return { action: "handled" as const };
    }
    if (!isBlockedText(event.text)) return { action: "continue" as const };
    if (!isRest(d, c) || overrideUntil > d.getTime()) { turn = "brook"; return { action: "continue" as const }; }
    say(restReply(c));
    return { action: "handled" as const };
  });
  pi.on("agent_end", () => { turn = "agent"; });
  pi.on("tool_call", () => {
    const d = now(), c = config();
    if (turn !== "brook" || !isRest(d, c) || overrideUntil > d.getTime()) return;
    return { block: true, reason: `Blocked by brook's health hours: rest time (${c.restFrom} to ${c.restUntil}). Stop and tell him it's rest time; he can type "override: <reason>".` };
  });
  return { tick };
}
