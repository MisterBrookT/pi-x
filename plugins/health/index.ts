import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dayKey, isRest, isWarnTime, isWorkRequest, loadConfig, logOverride, parseOverride, restReply, type HealthConfig } from "./rules.ts";

export const MSG = "pix-health";
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** Status row text (the row above the input, Mac and phone). Empty outside the evening. */
export function healthStatus(d: Date, c: HealthConfig, overrideUntil = 0): string {
  if (overrideUntil > d.getTime()) return `Override until ${hhmm(new Date(overrideUntil))}`;
  if (isRest(d, c)) return `Rest time until ${c.restUntil}`;
  if (isWarnTime(d, c)) return `Wrap up, rest at ${c.restFrom}`;
  return "";
}

export default function health(pi: ExtensionAPI, opts: { now?: () => Date; config?: () => HealthConfig; log?: (e: Record<string, unknown>) => void } = {}) {
  const now = opts.now ?? (() => new Date()), config = opts.config ?? (() => loadConfig()), log = opts.log ?? logOverride;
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
    // A session opened after 18:00 doesn't get the warning; the status row says it.
    if (isWarnTime(d, c) || isRest(d, c)) warned = dayKey(d);
    tick(); clearInterval(timer); timer = setInterval(tick, 60_000); timer.unref?.();
  });
  pi.on("session_shutdown", () => { clearInterval(timer); timer = undefined; });
  pi.on("input", (event, ctx) => {
    const d = now(), c = config(), reason = parseOverride(event.text);
    if (reason) {
      overrideUntil = d.getTime() + c.overrideMinutes * 60_000;
      log({ session: pi.getSessionName?.() ?? ctx.sessionManager?.getSessionId?.(), reason, minutes: c.overrideMinutes, source: event.source });
      ctx.ui.setStatus(MSG, healthStatus(d, c, overrideUntil));
      say(`Override on for ${c.overrideMinutes} min (until ${hhmm(new Date(overrideUntil))}). Logged.`);
      return { action: "handled" as const };
    }
    if (!isRest(d, c) || overrideUntil > d.getTime() || !isWorkRequest(event.text)) return { action: "continue" as const };
    say(restReply(c));
    return { action: "handled" as const };
  });
  return { tick };
}
