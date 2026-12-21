import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { quietly } from "../core/stale.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { singleInterval, stopSingle } from "../core/single-timer.ts";
import { startUsage } from "./usage.ts";
import { healthRun } from "./runner.ts";
import { recordPrOwner } from "./builds.ts";
import { scanOutages } from "./outages.ts";
import { logRead } from "../core/phidb.ts";
import { usage, view } from "./home.ts";
import { renderText } from "./view.ts";
import { watchSlashCommands } from "../core/usage.ts";
import { statusOnce } from "../core/status-once.ts";
import { dropDisplayOnly, ONLY_YOU } from "../core/display-only.ts";
import { isBrookText, isEvening, hourKey, warnText, dbWarned, loadConfig, logHealth, type WarnStore, type HealthConfig } from "./rules.ts";
import { promptRecap, realPromptRecapSources } from "./prompt-recap.ts";

export const MSG = "phi-health";
// The evening is by the minute (HH:MM), so check once a minute.
const TICK_MS = 60_000;
/** The footer's evening mark: one moon (the page adds the tooltip "evening", health/web.ts). Empty outside the evening. */
export const MOON = "☾";
export function healthStatus(d: Date, c: HealthConfig): string {
  if (isEvening(d, c)) return MOON;
  return "";
}

async function outageTick() {
  const rows = logRead("session", Date.now() - 24 * 60 * 60_000).reduce((m, r) => {
    const d = r.data ?? {}, fields = d.fields ?? d, id = fields.id ?? d.id ?? d.session;
    if (id) m.set(id, { ...(m.get(id) ?? {}), id, ...fields });
    return m;
  }, new Map<string, Record<string, unknown>>());
  await scanOutages({ sessions: [...rows.values()] as import("./outages.ts").SessionHealth[], notify: async a => {
    const { makeNotify } = await import("./builds.ts");
    await makeNotify((await import("../chat/alert.ts")).deliverAlert, async () => ({ name: "tools", lead: undefined }))(a);
  } });
}

export default function health(pi: ExtensionAPI, opts: { now?: () => Date; config?: () => HealthConfig; log?: (e: Record<string, unknown>) => void; warned?: WarnStore } = {}) {
  const now = opts.now ?? (() => new Date()), config = opts.config ?? (() => loadConfig()), log = opts.log ?? logHealth, warned = opts.warned ?? dbWarned();
  const statusSet = statusOnce();
  let timer: ReturnType<typeof setInterval> | undefined, ui: ExtensionContext | undefined;
  const say = (text: string) => pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  const tick = () => { statusSet.set(ui?.ui, MSG, healthStatus(now(), config()) || undefined); };
  pi.on("session_start", (_e, ctx) => {
    ui = ctx;
    watchSlashCommands(pi, ctx); // the slash usage counts /health agents usage shows (from /pulse)
    statusSet.forget();
    // brook 11-20: CPU/memory monitor, one row a minute in phi.db (health/usage.ts).
    if (!opts.now) try { startUsage(() => ({ session: ctx.sessionManager?.getSessionId?.(), name: ctx.sessionManager?.getSessionName?.(), cwd: ctx.cwd }), (fn, ms) => singleInterval("proc-usage", fn, ms)); } catch {}
    // brook 12-05 (B v2): the health runner (health/runner.ts), the one writer of system alerts on 4u; every Phi process
    // ticks it, kv health-run-at keeps it to one run per ~10 min. Subagent children never run it.
    if (!opts.now && !process.env.PI_SUBAGENT_CHILD) singleInterval("health-run", () => { void healthRun().catch(() => {}); void import("./builds.ts").then(b => b.buildsRun()).catch(() => {}); void outageTick().catch(() => {}); }, TICK_MS);
    tick(); clearInterval(timer); timer = setInterval(quietly(tick), TICK_MS); timer.unref?.();
  });
  // brook 12-19: /health is one home with subviews (home.ts), replacing /pulse: summary, dev, <repo>, agents, mac, rhythm.
  // Display only (MSG is in core/display-only.ts), read from caches so it opens at once.
  pi.registerCommand?.("health", { description: `Health home: summary; ${usage()}`, handler: async (args: string) => {
    const text = renderText(view(args));
    pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  } });
  pi.registerCommand?.("prompt-recap", { description: "Read-only recap of local jobs, sessions, cached PR/CI, release state, blockers and today's local git evidence", handler: async (_args: string, ctx: ExtensionContext) => {
    const text = promptRecap(realPromptRecapSources(pi, ctx.cwd));
    pi.sendMessage({ customType: MSG, content: text, display: true, details: { text } }, { triggerTurn: false });
  } });
  // Issue #155: a PR opened by any session or worker gets an owner record, so its red build reaches the opener and the lead.
  pi.on("tool_result", (event, ctx) => { try { recordPrOwner(event as Parameters<typeof recordPrOwner>[0], ctx.sessionManager?.getSessionId?.(), process.env.PI_SUBAGENT_PARENT_SESSION); } catch {} return undefined; });
  pi.on("session_shutdown", () => { stopSingle("proc-usage"); stopSingle("health-run"); clearInterval(timer); timer = undefined; });
  pi.on("input", (event, _ctx) => {
    const d = now(), c = config();
    // brook 11-09: a subagent child's task prompt comes from a session, never from brook typing; it never warns.
    if (process.env.PI_SUBAGENT_CHILD || !isBrookText(event.text) || !isEvening(d, c)) return { action: "continue" as const };
    // brook 11-19: nothing is blocked; the first message in each clock hour (any session) shows one warning.
    // brook 11-20: no 'work late' override; health only warns.
    try { const k = hourKey(d); if (warned.last() !== k) { warned.mark(k); say(warnText(d)); log({ warned: k, source: event.source }); } } catch {}
    return { action: "continue" as const };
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
  registerMessageRenderer(pi, MSG, (m: any, _o: any, theme: any) => new Text(`${theme.bg("selectedBg", theme.fg("muted", ` ${ONLY_YOU} `))}\n${theme.fg("dim", String(m.content ?? ""))}`, 0, 0));
  return { tick };
}
