import { quiet, quietly } from "../core/stale.ts";
import { setLoaderBusy, tickSubscribe, tickUnsubscribe } from "../shared/screen-tick.ts";
import { screenFooter, setScreenPart, statusPart } from "../core/screen-state.ts";
import { footerNotices, statusRowText } from "./status-text.ts";
import { setOrderedWidget } from "../core/widget-order.ts";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { fastModeActiveFor } from "../core/fast-mode.js";
import { AUTO_KEY, effectiveAutoModel, modelLabel } from "../core/model-auto.ts";
import { SUBAGENT_SPINNER_FRAMES, SUBAGENT_SPINNER_INTERVAL_MS } from "../shared/subagent-spinner.ts";
import { cacheHitPart, defaultFooterOptions, formatTokens, tokenSpeed, type FooterOptions } from "./footer.js";
import { stripOn, stripWidth, onStripChange } from "../shared/strip-registry.ts";
import { capWidth } from "../shared/strip-render.ts";
import { stripText, stripExtra } from "../core/strip-line.ts";
import { openQuestions } from "../core/question-events.ts";
import { backgroundState } from "../core/background-state.ts";
import { currentSubagentRows } from "../core/subagent-line.ts";
import { registerStripCommand } from "./strip-page.ts";
import { sessionContextUsage, sessionEntries } from "../core/session-cache.ts";



function shortCwd(cwd: string): string {
  const home = resolve(homedir());
  const rel = relative(home, resolve(cwd));
  return rel === "" ? "~" : rel !== ".." && !rel.startsWith(`..${sep}`) ? `~${sep}${rel}` : cwd;
}

// brook 2026-11-22: the footer metrics are pieces of the one strip registry (/strip, phi.db kv "strip").
async function loadOptions(): Promise<FooterOptions> {
  return Object.fromEntries((Object.keys(defaultFooterOptions) as (keyof FooterOptions)[]).map(k => [k, stripOn(k)])) as unknown as FooterOptions;
}

type FooterData = { getExtensionStatuses(): ReadonlyMap<string, string>; getGitBranch(): string | null | undefined; onBranchChange(f: () => void): () => void };
type UsageSum = { n: number; last: unknown; leaf: string | null | undefined; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; hitRead: number; hitPrompt: number };
const emptySum = (): UsageSum => ({ n: 0, last: undefined, leaf: undefined, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, hitRead: 0, hitPrompt: 0 });

export default function (pi: ExtensionAPI) {
  let options = { ...defaultFooterOptions };
  let firstOutputAt: number | undefined;
  let latestSpeed: number | undefined;
  let installFooter: ((ctx: ExtensionContext) => void) | undefined;
  // brook 11-24: line 1 is the path, nothing else (pins and goal state were removed).

  pi.on("message_start", (event) => {
    if (event.message.role === "assistant") firstOutputAt = undefined;
  });
  pi.on("message_update", (event) => {
    const type = event.assistantMessageEvent.type;
    if (!firstOutputAt && (type === "text_delta" || type === "thinking_delta" || type === "toolcall_delta")) firstOutputAt = Date.now();
  });
  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") {
      latestSpeed = tokenSpeed(event.message.usage.output, firstOutputAt ?? event.message.timestamp, Date.now(), latestSpeed);
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    options = await loadOptions();
    installFooter?.(ctx);
  });

  // footer.* is computed here from events (message_end, model/thinking change, status change) and cached
  // in the one store (core/screen-state.ts, footer part); render() only lays it out (brook 11-10, core step 4d).
  let cur: { ctx: ExtensionContext; footerData: FooterData } | undefined;
  let usageSum: UsageSum = emptySum();
  let builtLeaf: string | null | undefined = null, built = false, builtRoute: unknown;
  const refreshFooter = () => {
    if (!cur) return;
    const { ctx, footerData } = cur;
    // The sums only grow with new entries: add what is new since the last refresh instead of walking the whole session.
    // Session reads go through core/session-cache.ts (brook 11-09, typing-perf.test.mjs).
    const leaf = ctx.sessionManager.getLeafId();
    const entries = leaf === usageSum.leaf ? [] : sessionEntries(ctx);
    if (leaf !== usageSum.leaf && (entries.length < usageSum.n || entries[usageSum.n - 1] !== usageSum.last)) usageSum = emptySum();
    let { input, output, cacheRead, cacheWrite, cost, hitRead, hitPrompt } = usageSum;
    for (let k = leaf === usageSum.leaf ? 0 : usageSum.n; k < entries.length; k++) { const entry = entries[k];
      const usage = entry.type === "message" && (entry.message.role === "assistant" || entry.message.role === "toolResult")
        ? entry.message.usage : (entry.type === "branch_summary" || entry.type === "compaction") ? entry.usage : undefined;
      if (usage) { input += usage.input; output += usage.output; cacheRead += usage.cacheRead; cacheWrite += usage.cacheWrite; cost += usage.cost.total; }
      // CH = session average since the last compaction (cacheHitAverage, brook 11-09), summed incrementally.
      if (entry.type === "compaction" || entry.type === "branch_summary") { hitRead = 0; hitPrompt = 0; }
      if (entry.type === "message" && entry.message.role === "assistant") {
        const u = (entry.message as AssistantMessage).usage;
        hitRead += u.cacheRead; hitPrompt += u.input + u.cacheRead + u.cacheWrite;
      }
    }
    if (leaf !== usageSum.leaf) usageSum = { n: entries.length, last: entries[entries.length - 1], leaf, input, output, cacheRead, cacheWrite, cost, hitRead, hitPrompt };
    const sessionHit = hitPrompt > 0 ? hitRead / hitPrompt * 100 : undefined;
    const parts: string[] = [];
    if (options.input && input) parts.push(`↑${formatTokens(input)}`);
    if (options.output && output) parts.push(`↓${formatTokens(output)}`);
    if (options.cacheRead && cacheRead) parts.push(`R${formatTokens(cacheRead)}`);
    if (options.cacheWrite && cacheWrite) parts.push(`W${formatTokens(cacheWrite)}`);
    if (options.cacheHit && sessionHit !== undefined) parts.push(cacheHitPart(sessionHit));
    if (options.tokenSpeed && latestSpeed !== undefined) parts.push(`${latestSpeed.toFixed(1).padStart(5)} tok/s`);
    if (options.cost && cost) parts.push(`$${cost.toFixed(3)}`);
    const context = sessionContextUsage(ctx);
    if (options.context && context) parts.push(`${context.percent === null ? "?" : context.percent.toFixed(1).padStart(4) + "%"}/${formatTokens(context.contextWindow)}`);
    const model = ctx.model;
    const auto = !!model && `${model.provider}/${model.id}` === AUTO_KEY;
    builtRoute = auto ? effectiveAutoModel(pi, ctx) : undefined;
    let right = modelLabel(model, auto ? builtRoute : model, auto || (options.thinking && model?.reasoning) ? (ctx.thinkingLevel ?? "off") : undefined);
    if (!auto && options.thinking && model?.reasoning && (ctx.thinkingLevel ?? "off") === "off") right += " off";
    if (options.provider && model && !auto) right = `(${model.provider}) ${right}`;
    // "fast" only when the model that answers sends the fast request (Auto: its routed model).
    if (fastModeActiveFor(auto ? builtRoute : model)) right += " fast";
    if (!stripOn("model")) right = "";
    const rawStatuses = footerData.getExtensionStatuses();
    // brook dislikes "·": every status the footer shows uses two spaces instead.
    const get = (k: string) => rawStatuses.get(k)?.replace(/\s*·\s*/g, "  ");
    const branch = footerData.getGitBranch();
    // The one footer model (brook 11-11): every screen renders these slots; the Mac, iPad and iPhone decide nothing.
    setScreenPart("footer", {
      path: stripOn("folder") ? `${shortCwd(ctx.cwd)}${branch ? ` (${branch})` : ""}` : "",
      // Jobs and waits live in the status row above the input (statusRowText).
      metrics: parts.join(" ") || undefined,
      // Notices beside the stats, fixed order: talk, health, "4u N held" (brook 11-11).
      notices: footerNotices(rawStatuses),
      right,
    });
    builtLeaf = leaf; built = true;
  };
  const refreshSoon = () => { refreshFooter(); cur && setImmediate(() => { refreshFooter(); requestPaint(); }); };
  let requestPaint = () => {};
  for (const e of ["model_select", "thinking_level_select", "session_compact", "session_tree", "turn_end", "agent_end"] as const) pi.on(e as any, () => { refreshFooter(); requestPaint(); });
  // message_end runs before Pi appends the message to the session: refresh again right after.
  pi.on("message_end", () => refreshSoon());

  installFooter = (ctx) => { installStatusRow(ctx); ctx.ui.setFooter((tui, theme, footerData) => {
    liveStatuses = () => footerData.getExtensionStatuses();
    cur = { ctx, footerData }; built = false;
    requestPaint = () => tui.requestRender();
    watchStatuses(footerData.getExtensionStatuses());
    const unsubscribe = footerData.onBranchChange(() => { refreshFooter(); tui.requestRender(); });
    refreshFooter();
    return {
      dispose: () => { unsubscribe(); if (cur?.footerData === footerData) { cur = undefined; requestPaint = () => {}; } },
      invalidate() {},
      render(fullWidth: number): string[] {
        // brook 11-09 screenshot: the last column got cut on the right ("Kestrel mai", "lo"); keep one column free.
        const width = Math.max(1, fullWidth - 1);
        // An entry can land without an event we hear (Pi persists after message_end): a moved leaf (one cheap id read) rebuilds once.
        // Same for an Auto failover (model-chain swaps its route with no event): one in-memory query, compared by identity.
        // After /reload the old ctx throws until Pi swaps the footer (found by tests/subagent-lines-screen, brook 11-10): draw nothing for that frame.
        try { if (!built || ctx.sessionManager.getLeafId() !== builtLeaf || (builtRoute !== undefined && effectiveAutoModel(pi, ctx) !== builtRoute)) refreshFooter(); } catch { return []; }
        const f = screenFooter();
        if (!f) return [];
        const right = f.right;
        const metrics = [f.metrics, f.notices].filter(Boolean).join("  ");
        const room = width - visibleWidth(metrics) - visibleWidth(right);
        const rest = room >= 2 ? metrics + " ".repeat(room) + right : truncateToWidth(`${metrics}  ${right}`, Math.max(0, width));
        // Narrow panes: a label alone can be wider than the screen (crash 2026-10-15 at width 22).
        const stats = truncateToWidth(theme.fg("dim", rest), width);
        const location = truncateToWidth(f.path, width);
        // A session piece turned off in /strip leaves no blank line (brook 2026-11-22).
        return [...(location.trim() ? [truncateToWidth(theme.fg("dim", location), width)] : []), ...(rest.trim() ? [stats] : [])];
      },
    };
  }); };

  // One line just above the input, like Pi's "Working" row: spinner + muted text while something temporary runs
  // (other sessions we wait on, background jobs, next check). One line when there is something to say, else 0 lines (brook 11-05: blank rows read as a gap).
  let liveStatuses: () => ReadonlyMap<string, string> = () => new Map();
  const STATUS_ROW_HOLD_MS = 1_200;
  let stripGen = 0;
  let working = false, statusTui: { requestRender(): void } | undefined;
  // rows.status has one writer: this listener, run when a status changes (or a turn starts/ends), never a paint
  // (brook 11-10, core step 4: the phone saw a stale row while the Mac did not repaint).
  const publishStatus = () => {
    const text = statusRowText(liveStatuses());
    // While working the row keeps only a wait: the strip says it (liveActivity reads it from the rows for the lists; the
    // phone hides a status row equal to the working line). Jobs show only when idle.
    setScreenPart("status", statusPart(text, working));
    // The row's text even while working (statusPart is idle-only), for /btw's job line.
    setScreenPart("statusText", text);
    refreshFooter();
  };
  // Pi has no status-change event; the footer data's status map is the one place every setStatus lands, so we hook it.
  // 4u 11-13 ("remote on" gone after a reload): Pi clears this map on reload but keeps the object, so the wrap is done
  // once and calls whichever footer instance is current. A wrap that kept its own publishStatus went on calling the
  // instance the reload had just replaced, and a status set after the reload was not drawn until something else repainted.
  const watchStatuses = (map: ReadonlyMap<string, string>) => {
    const m = map as Map<string, string> & { __phiWatched?: { publish: () => void } | true };
    const changed = () => { publishStatus(); requestPaint(); };
    // (A map wrapped by the code before this fix carries `true`: wrap it again, once; its old hook calls a dead instance.)
    if (typeof m.__phiWatched === "object") { m.__phiWatched.publish = changed; return publishStatus(); }
    const slot = m.__phiWatched = { publish: changed };
    const set = m.set.bind(m), del = m.delete.bind(m), clear = m.clear.bind(m);
    m.set = (k, v) => { set(k, v); slot.publish(); return m; };
    m.delete = (k) => { const r = del(k); slot.publish(); return r; };
    m.clear = () => { clear(); slot.publish(); };
    publishStatus();
  };
  pi.on("agent_start", () => { setLoaderBusy(true); working = true; publishStatus(); statusTui?.requestRender(); });
  pi.on("agent_end", (_e, ctx) => { setLoaderBusy(false); working = false; publishStatus(); try { ctx.ui.setWorkingMessage?.(undefined); } catch {} statusTui?.requestRender(); });
  const installStatusRow = (ctx: ExtensionContext) => setOrderedWidget(ctx.ui, "phi-status", (tui: any, theme: any) => {
    statusTui = tui;
    let timer = false;
    // brook 11-20 (one spinner): the wait spinner rides the shared screen tick (shared/screen-tick.ts), no own interval.
    const animate = (on: boolean) => {
      if (on && !timer) { timer = true; tickSubscribe("footer-status", { ms: SUBAGENT_SPINNER_INTERVAL_MS, tui }); }
      if (!on && timer) { timer = false; tickUnsubscribe("footer-status"); }
    };
    // brook 11-10 (jitter): a row that ends and comes back within a second (a wait settling and reopening) collapsed and
    // regrew, moving the input up and down twice. An emptied row keeps its last text for STATUS_ROW_HOLD_MS first.
    let lastRow: string | undefined, holdUntil = 0, holdTimer: ReturnType<typeof setTimeout> | undefined, rowGen = stripGen;
    const held = (): string[] => {
      if (rowGen !== stripGen) lastRow = undefined; // a /strip change shows at once, no hold
      if (lastRow === undefined) return [];
      const now = Date.now();
      if (!holdUntil) holdUntil = now + STATUS_ROW_HOLD_MS;
      if (now >= holdUntil) { lastRow = undefined; holdUntil = 0; return []; }
      if (!holdTimer) { holdTimer = setTimeout(quietly(() => { holdTimer = undefined; tui.requestRender(); }), holdUntil - now); holdTimer.unref?.(); }
      return [lastRow];
    };
    const shown = (line: string): string[] => { lastRow = line; rowGen = stripGen; holdUntil = 0; return [line]; };
    return {
      dispose: () => { animate(false); clearTimeout(holdTimer); },
      invalidate() {},
      render(width: number): string[] {
        // While working, Pi's Working row is the only spinner and shows the one live line (core workingPart: "Thinking..." /
        // "Waiting on phi (x)"), the same words as the phone's Thinking row and every session list. Our row is 0 lines
        // (brook 11-05: a blank line here stacked on Pi's own spacer into a gap above the 4u strip).
        // Idle: "Waiting on <sessions>…" spins like Working (brook 10-31); anything else (background jobs) is static text,
        // so an idle session with only a job repaints nothing on a timer (brook 11-03, idle CPU).
        // The row comes from the one screen model (core/screen-state.ts): same text and kind on every screen.
        // brook 2026-11-22: no separate status row; waits and jobs ride the one work line with the workers
        // ("2 workers, 1 job  opus-5-5 task  9m"). Subagents "each" / "off": the line keeps only the waits and jobs.
        // brook 12-03: the Mac strip is the phone strip: one function (core/strip-line.ts) builds helpers, questions, waits,
        // check, jobs and the 4u count, spaces only. Pi's Working row keeps its own text; this line never spins while working.
        const st = statusRowText(liveStatuses());
        const helpers = currentSubagentRows().filter(r => r.running !== false).length;
        const text = stripText({ helpers, questions: openQuestions(ctx.sessionManager?.getSessionId?.()).length, status: st, jobs: backgroundState(pi).running, extra: stripExtra() });
        const line = text ? truncateToWidth(((!working && /waiting on /.test(text)) ? SUBAGENT_SPINNER_FRAMES[0] + " " : "") + text, width, "") : undefined;
        const spin = !!line && line.startsWith(SUBAGENT_SPINNER_FRAMES[0]);
        animate(spin);
        if (!line) return held(); // nothing to say: 0 lines, no blank gap above the strip (brook 11-05), after the hold
        if (!spin) return shown(theme.fg("muted", line));
        // A wait spins in the muted tone, never the agents' accent colour (brook 11-09: it read like a worker).
        const frame = SUBAGENT_SPINNER_FRAMES[Math.floor(Date.now() / SUBAGENT_SPINNER_INTERVAL_MS) % SUBAGENT_SPINNER_FRAMES.length];
        return shown(theme.fg("muted", frame + line.slice(SUBAGENT_SPINNER_FRAMES[0].length)));
      },
    };
  });

  // brook 2026-11-22: /strip (was /footer) sets every piece around the input; a change repaints at once.
  onStripChange("footer", () => { stripGen++; void quiet(() => loadOptions().then(o => { options = o; refreshFooter(); requestPaint(); statusTui?.requestRender(); })); });
  registerStripCommand(pi);
}
