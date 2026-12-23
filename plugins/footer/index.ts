import { quiet, hostPart, quietly } from "../shared/host-services.ts";
import { setLoaderBusy } from "../shared/screen-tick.ts";
import { bindStatusHost, footerNotices, statusRowText, type StatusHost } from "./status-text.ts";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { shortModel } from "./short-name.ts";

/** What the Phi app lends this plugin (plugins/footer/host.ts). Plain Pi draws the same footer and status row from Pi's own data; the app adds the
 *  Auto model and fast mode labels, talk mode, the one screen model the phone shares, the helper/question counts, and session reads memoized by leaf. */
export interface FooterHost extends StatusHost {
  setScreenPart(key: string, value: unknown): void;
  statusPart(text: string | undefined, working?: boolean): unknown;
  setOrderedWidget(ui: unknown, key: string, content: unknown): void;
  fastModeActiveFor(model: unknown): boolean;
  AUTO_KEY: string;
  effectiveAutoModel(pi: ExtensionAPI, ctx: ExtensionContext): ModelLike | undefined;
  autoThinking(pi: ExtensionAPI): string | undefined;
  modelLabel(selected: ModelLike | undefined, effective: ModelLike | undefined, thinking?: string): string;
  stripText(input: { helpers: number; status: string | undefined; jobs: number; questions: number }): string;
  openQuestions(session?: string): unknown[];
  sessionEntries(ctx: ExtensionContext): any[];
  sessionContextUsage(ctx: ExtensionContext): ReturnType<ExtensionContext["getContextUsage"]>;
}
type ModelLike = { provider: string; id: string; name?: string; reasoning?: boolean };
/** Pi's own label: "<model> <thinking level>" (the thinking word only when the model reasons and the level is on). */
const plainLabel = (m: ModelLike | undefined, thinking?: string): string => !m ? "no-model" : [m.id, thinking && thinking !== "off" ? thinking : ""].filter(Boolean).join(" ");

import { cacheHitPart, defaultFooterOptions, formatTokens, type FooterOptions } from "./footer.ts";
import { bindStripHost, stripOn, stripWidth, onStripChange } from "../shared/strip-registry.ts";
import { capWidth } from "../shared/strip-render.ts";
import { registerStripCommand } from "./strip-page.ts";
import { QUESTION_CLOSE, QUESTION_OPEN } from "../shared/ask-question.ts";
import { backgroundState } from "../shared/background-state.ts";
import { currentSubagentRows } from "../shared/subagent-line.ts";



function shortCwd(cwd: string): string {
  const home = resolve(homedir());
  const rel = relative(home, resolve(cwd));
  return rel === "" ? "~" : rel !== ".." && !rel.startsWith(`..${sep}`) ? `~${sep}${rel}` : cwd;
}

// brook 2026-11-22: the footer metrics are pieces of the one strip registry (/strip, phi.db kv "strip").
async function loadOptions(): Promise<FooterOptions> {
  return Object.fromEntries((Object.keys(defaultFooterOptions) as (keyof FooterOptions)[]).map(k => [k, stripOn(k)])) as unknown as FooterOptions;
}

/** The footer's pieces, kept apart so the one row can drop them in a fixed order. */
export type FooterLayout = { cwd: string; branch: string; context?: string; stats: string[]; notices?: string; model: string; right: string };

/** brook 12-20: the footer is ONE line. Left: cwd (branch), stats, context, notices; right: model thinking.
 * When it does not fit, pieces go in this order, first to last: the provider, the notices (they also show above the input),
 * the other stats, the branch, then the cwd shortens from the left with … and goes, then the context; the model goes last
 * (cut with … at the end). Never wider than `width` (visible width). @public */
export function footerLine(l: FooterLayout, width: number): string {
  const w = visibleWidth;
  const compose = (s: { right: string; notices: boolean; stats: boolean; branch: boolean; cwd: string; context: boolean }) => {
    const left = [[s.cwd, s.branch ? l.branch : ""].filter(Boolean).join(" "), [...(s.stats ? l.stats : []), ...(s.context && l.context ? [l.context] : [])].join(" "), s.notices ? l.notices ?? "" : ""].filter(Boolean).join("  ");
    if (!s.right) return left;
    if (!left) return " ".repeat(Math.max(0, width - w(s.right))) + s.right;
    return left + " ".repeat(Math.max(2, width - w(left) - w(s.right))) + s.right;
  };
  let s = { right: l.right, notices: true, stats: true, branch: true, cwd: l.cwd, context: true };
  const steps: ((x: typeof s) => typeof s)[] = [
    x => ({ ...x, right: l.model }), x => ({ ...x, notices: false }), x => ({ ...x, stats: false }), x => ({ ...x, branch: false }),
    x => { // the cwd keeps its end: "…/tools/phi"
      if (!x.cwd) return x;
      let tail = x.cwd;
      while (tail.length > 3 && w(compose({ ...x, cwd: "…" + tail })) > width) tail = tail.slice(1);
      return { ...x, cwd: "…" + tail };
    },
    x => ({ ...x, cwd: "" }), x => ({ ...x, context: false }),
  ];
  for (const step of [(x: typeof s) => x, ...steps]) { s = step(s); const line = compose(s); if (w(line) <= width) return line; }
  return truncateToWidth(l.model, Math.max(0, width));
}

type FooterData = { getExtensionStatuses(): ReadonlyMap<string, string>; getGitBranch(): string | null | undefined; onBranchChange(f: () => void): () => void };
type UsageSum = { n: number; last: unknown; leaf: string | null | undefined; input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; hitRead: number; hitPrompt: number };
const emptySum = (): UsageSum => ({ n: 0, last: undefined, leaf: undefined, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, hitRead: 0, hitPrompt: 0 });

export default function (pi: ExtensionAPI) {
  const host = () => hostPart<FooterHost>(pi, "footer");
  // Plain Pi counts open questions from the question picker's own events; the host's list survives a /reload too.
  const asking = new Set<string>();
  pi.events?.on?.(QUESTION_OPEN, (d: any) => { if (d?.id) asking.add(String(d.id)); });
  pi.events?.on?.(QUESTION_CLOSE, (d: any) => { asking.delete(String(d?.id)); });
  const sessionEntries = (ctx: ExtensionContext): any[] => host().sessionEntries?.(ctx) ?? ctx.sessionManager.getEntries();
  const sessionContextUsage = (ctx: ExtensionContext) => host().sessionContextUsage ? host().sessionContextUsage!(ctx) : ctx.getContextUsage?.();
  const setScreenPart = (key: string, value: unknown) => host().setScreenPart?.(key, value);
  const setOrderedWidget = (ui: any, key: string, content: unknown) => host().setOrderedWidget ? host().setOrderedWidget!(ui, key, content) : ui.setWidget?.(key, content);
  let options = { ...defaultFooterOptions };
  let installFooter: ((ctx: ExtensionContext) => void) | undefined;
  // brook 11-24: line 1 is the path, nothing else (pins and goal state were removed).

  bindStripHost(pi);
  pi.on("session_start", async (_event, ctx) => {
    bindStripHost(pi); bindStatusHost(pi);
    options = await loadOptions();
    installFooter?.(ctx);
  });

  // footer.* is computed here from events (message_end, model/thinking change, status change) and cached
  // in the one store (core/screen-state.ts, footer part); render() only lays it out (brook 11-10, core step 4d).
  let cur: { ctx: ExtensionContext; footerData: FooterData } | undefined;
  let usageSum: UsageSum = emptySum();
  let layout: FooterLayout | undefined;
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
    let contextPart: string | undefined;
    if (options.input && input) parts.push(`↑${formatTokens(input)}`);
    if (options.output && output) parts.push(`↓${formatTokens(output)}`);
    if (options.cacheRead && cacheRead) parts.push(`R${formatTokens(cacheRead)}`);
    if (options.cacheWrite && cacheWrite) parts.push(`W${formatTokens(cacheWrite)}`);
    if (options.cacheHit && sessionHit !== undefined) parts.push(cacheHitPart(sessionHit));
    if (options.cost && cost) parts.push(`$${cost.toFixed(3)}`);
    const context = sessionContextUsage(ctx);
    if (options.context && context) parts.push(contextPart = `${context.percent === null ? "?" : context.percent.toFixed(1).padStart(4) + "%"}/${formatTokens(context.contextWindow)}`);
    const model = ctx.model;
    const h = host(), autoKey = h.AUTO_KEY;
    const auto = !!model && !!autoKey && `${model.provider}/${model.id}` === autoKey;
    const route = auto ? h.effectiveAutoModel?.(pi, ctx) : undefined;
    builtRoute = route;
    // brook 12-21: Auto shows the level its routed entry sends (the session's role entry, `neon:high`), else the session's.
    const level = (auto && route ? h.autoThinking?.(pi) : undefined) ?? ctx.thinkingLevel ?? "off";
    const shown = auto || (options.thinking && model?.reasoning) ? level : undefined;
    let model0 = h.modelLabel ? h.modelLabel(model, auto ? shortModel(route) : model, shown) : plainLabel(model, shown);
    if (!auto && options.thinking && model?.reasoning && (ctx.thinkingLevel ?? "off") === "off") model0 += " off";
    // "fast" only when the model that answers sends the fast request (Auto: its routed model).
    if (h.fastModeActiveFor?.(auto ? route : model)) model0 += " fast";
    if (!stripOn("model")) model0 = "";
    const right = model0 && options.provider && model && !auto ? `(${model.provider}) ${model0}` : model0;
    const rawStatuses = footerData.getExtensionStatuses();
    // brook dislikes "·": every status the footer shows uses two spaces instead.
    const get = (k: string) => rawStatuses.get(k)?.replace(/\s*·\s*/g, "  ");
    const branch = footerData.getGitBranch();
    const folder = stripOn("folder");
    layout = { cwd: folder ? shortCwd(ctx.cwd) : "", branch: folder && branch ? `(${branch})` : "", context: contextPart, stats: parts.filter(p => p !== contextPart), notices: footerNotices(rawStatuses), model: model0, right };
    // The one footer model (brook 11-11): every screen renders these slots; the Mac, iPad and iPhone decide nothing.
    setScreenPart("footer", {
      path: stripOn("folder") ? `${shortCwd(ctx.cwd)}${branch ? ` (${branch})` : ""}` : "",
      // Jobs live in the status row above the input (statusRowText).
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
  // #151: Auto's route moved while idle (account/chain.ts): repaint, no turn needed.
  pi.events?.on?.("phi:auto-model:changed", () => { try { refreshFooter(); } catch {} requestPaint(); });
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
        try { if (!built || ctx.sessionManager.getLeafId() !== builtLeaf || (builtRoute !== undefined && host().effectiveAutoModel?.(pi, ctx) !== builtRoute)) refreshFooter(); } catch { return []; }
        if (!layout) return [];
        const line = footerLine(layout, width);
        // A session piece turned off in /strip leaves no blank line (brook 2026-11-22).
        return line.trim() ? [truncateToWidth(theme.fg("dim", line), width)] : [];
      },
    };
  }); };

  // One line just above the input, like Pi's "Working" row: spinner + muted text while something temporary runs
  // (background jobs, next check). One line when there is something to say, else 0 lines (brook 11-05: blank rows read as a gap).
  let liveStatuses: () => ReadonlyMap<string, string> = () => new Map();
  const STATUS_ROW_HOLD_MS = 1_200;
  let stripGen = 0;
  let working = false, statusTui: { requestRender(): void } | undefined;
  // rows.status has one writer: this listener, run when a status changes (or a turn starts/ends), never a paint
  // (brook 11-10, core step 4: the phone saw a stale row while the Mac did not repaint).
  const publishStatus = () => {
    const text = statusRowText(liveStatuses());
    // Jobs show only when idle.
    setScreenPart("status", host().statusPart?.(text, working));
    // The row's text even while working (statusPart is idle-only), for /btw's job line.
    setScreenPart("statusText", text);
    refreshFooter();
  };
  // Pi has no status-change event; the footer data's status map is the one place every setStatus lands, so we hook it.
  // 4u 11-13 ("remote on" gone after a reload): Pi clears this map on reload but keeps the object, so the wrap is done
  // once and calls whichever footer instance is current. A wrap that kept its own publishStatus went on calling the
  // instance the reload had just replaced, and a status set after the reload was not drawn until something else repainted.
  // The hook is dropped at session_shutdown: Pi can set a status on the kept map before the next instance's footer is up,
  // and this instance's pi throws by then.
  let unwatch = () => {};
  pi.on("session_shutdown", () => unwatch());
  const watchStatuses = (map: ReadonlyMap<string, string>) => {
    const m = map as Map<string, string> & { __phiWatched?: { publish: () => void } | true };
    const changed = () => { publishStatus(); requestPaint(); };
    unwatch = () => { const w = m.__phiWatched; if (typeof w === "object" && w.publish === changed) w.publish = () => {}; };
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
    // brook 11-10 (jitter): a row that ends and comes back within a second (a wait settling and reopening) collapsed and
    // regrew, moving the input up and down twice. An emptied row keeps its last text for STATUS_ROW_HOLD_MS first.
    let lastRow: string | undefined, holdUntil = 0, holdTimer: ReturnType<typeof setTimeout> | undefined, rowGen = stripGen;
    const held = (): string[] => {
      if (rowGen !== stripGen) lastRow = undefined; // a /strip change shows at once, no hold
      if (lastRow === undefined) return [];
      const now = Date.now();
      if (!holdUntil) holdUntil = now + STATUS_ROW_HOLD_MS;
      if (now >= holdUntil) { lastRow = undefined; holdUntil = 0; return []; }
      if (!holdTimer) { holdTimer = setTimeout(quietly(() => { holdTimer = undefined; tui.requestRender(); }, pi), holdUntil - now); holdTimer.unref?.(); }
      return [lastRow];
    };
    const shown = (line: string): string[] => { lastRow = line; rowGen = stripGen; holdUntil = 0; return [line]; };
    return {
      dispose: () => { clearTimeout(holdTimer); },
      invalidate() {},
      render(width: number): string[] {
        // Pi's Working row is the only spinner. Our row is static text, so an idle session with only a job repaints nothing
        // on a timer (brook 11-03, idle CPU); empty, it is 0 lines (brook 11-05: no blank gap above the 4u strip).
        // The row comes from the one screen model (core/screen-state.ts): same text and kind on every screen.
        // brook 2026-11-22: no separate status row; jobs ride the one work line with the workers
        // ("2 workers, 1 job  opus-5-5 task  9m"). Subagents "each" / "off": the line keeps only the jobs.
        // brook 12-03: the Mac strip is the phone strip: one function (core/strip-line.ts) builds helpers, questions,
        // check, jobs and the 4u count, spaces only. Pi's Working row keeps its own text; this line never spins while working.
        const st = statusRowText(liveStatuses());
        const h = host(), helpers = currentSubagentRows().filter(r => r.running !== false).length;
        const questions = h.openQuestions?.(ctx.sessionManager?.getSessionId?.()).length ?? asking.size;
        const text = h.stripText ? h.stripText({ helpers, questions, status: st, jobs: backgroundState(pi).running })
          : [helpers ? `${helpers} helper${helpers === 1 ? "" : "s"}` : "", questions ? `${questions} question${questions === 1 ? "" : "s"}` : "", st ?? ""].filter(Boolean).join("  ");
        const line = text ? truncateToWidth(text, width, "") : undefined;
        if (!line) return held(); // nothing to say: 0 lines, no blank gap above the strip (brook 11-05), after the hold
        return shown(theme.fg("muted", line));
      },
    };
  });

  // brook 2026-11-22: /strip (was /footer) sets every piece around the input; a change repaints at once.
  onStripChange("footer", () => { stripGen++; void quiet(() => loadOptions().then(o => { options = o; refreshFooter(); requestPaint(); statusTui?.requestRender(); }), pi); });
  registerStripCommand(pi);
}
