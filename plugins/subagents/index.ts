import { hostPart, hostServices, quietly, withSpecialistExposure } from "../shared/host-services.ts";
import { readKnobs } from "../shared/config.ts";
import { registerRenderer } from "../shared/message-renderer.ts";
import { isAuto } from "../shared/auto-model.ts";
import { injectionMessage } from "../shared/injection.ts";
import { talkVia } from "../shared/talk-send.ts";
import { setPart } from "../shared/screen-parts.ts";
import { existsSync } from "node:fs";
import { tickSubscribe, tickUnsubscribe } from "../shared/screen-tick.ts";
import { ensureSubagentActive } from "./active-tool.ts";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import registerLsp from "@narumitw/pi-lsp/dist/index.ts";
// brook 12-15: pi-subagents is the plain npm package (exact pin, no patch); Phi changes it only from this wrapper.
import "./host-modules.ts"; // before pi-subagents: it then uses the running Pi, not a second one
import registerSubagents from "pi-subagents";
import { withModelNote } from "./model-note.ts";
import { hidingTold } from "./told-notices.ts";
import { simplifySubagent } from "./simple-subagent.ts";
import { supervisorDescription } from "./subagent-policy.ts";
import { withAnimatedSubagentWidgets } from "../shared/subagent-spinner.ts";
import { type Component, Container, Text } from "@earendil-works/pi-tui";
import { forgetWidget, reattachedLine, renderWidget, sessionJobs } from "./subagent-widget.ts";
import { SUBAGENT_CHECKS_CHANGED } from "../shared/subagent-line.ts";
import { SUBAGENT_JOBS_SEEN } from "../shared/subagent-line.ts";
import { clearOpen, closeOpen, openJobs } from "./open-runs.ts";
import { takeSubagentOwner } from "../shared/subagent-owner.ts";
import { withPhiToolGuidance } from "../shared/tool-guidance.ts";
import { quietSubagentAttention } from "./subagent-settings.ts";
import { withFleetLine } from "./fleet-line.ts";
import { registerChild } from "./child.ts";
import { wakeAfterRestart } from "./wake-after-restart.ts";

type RegisteredTool = Parameters<ExtensionAPI["registerTool"]>[0];

/** The parent's session key for open runs (status.json sessionId is the session file). */
const sessionKey = (ctx: any): string | undefined => { try { return ctx?.sessionManager?.getSessionFile?.() ?? ctx?.sessionManager?.getSessionId?.(); } catch { return undefined; } };
let toolCtx: unknown;

function boundedSubagentTool(pi: ExtensionAPI, tool: RegisteredTool) {
  tool = withSpecialistExposure(pi, withPhiToolGuidance(tool));
  // Native completion notifications remain upstream-owned; no separate wait tool.
  if (tool.name === "bg_wait") return;
  if (tool.name === "subagent_supervisor") {
    pi.registerTool({ ...tool, description: supervisorDescription });
    return;
  }
  if (tool.name !== "subagent") {
    pi.registerTool(tool);
    return;
  }
  // Auto is a virtual model; the child runs the model Auto routes to (effort: knobs.subagents.thinking).
  tool = simplifySubagent(tool, () => pi.getThinkingLevel(), selected => {
    if (!isAuto(selected)) return selected;
    const q: { model?: { provider: string; id: string } } = {};
    pi.events.emit("phi:auto-model:query", q);
    return q.model;
  }, id => {
    // brook 11-12: close drops a run from the open list; a running one is stopped too.
    const key = sessionKey(toolCtx);
    if (!key) return undefined;
    const live = sessionJobs(key).some(j => j.asyncId.startsWith(id));
    const hit = closeOpen(key, id);
    pi.events.emit("subagent:jobs-changed", {});
    return hit ? { id: hit, live } : undefined;
  }, () => openJobs(sessionKey(toolCtx), undefined, undefined, readKnobs()), () => readKnobs());
  const execute = tool.execute.bind(tool);
  pi.registerTool({
    ...tool,
    execute(toolCallId: string, params: Record<string, unknown>, signal: AbortSignal, onUpdate: Parameters<typeof execute>[3], rawCtx: unknown) {
      toolCtx = rawCtx;
      const ctx = withFleetLine(withAnimatedSubagentWidgets(rawCtx as Parameters<typeof execute>[4], pi));
      return execute(toolCallId, params, signal, onUpdate, ctx);
    },
  });
}

/** Upstream hides successful background completions; every message that reaches the model is shown (brook 11-09). */
export function visibleSubagentSend(send: (m: any, o?: any) => unknown) {
  return ((m: any, o?: any) => {
    if (m?.display !== false || typeof m.content !== "string") return send(m, o);
    const first = m.content.split("\n")[0]!.replace(/\*\*/g, "").slice(0, 160);
    return send(injectionMessage(m.customType ?? "subagent-notify", { kind: "subagent", summary: first, text: m.content, details: m.details }), o);
  }) as never;
}

/** The tool's call and result rows go through nativeLine (core/native-text.ts). */
function nativeRendered(pi: ExtensionAPI, tool: RegisteredTool): RegisteredTool {
  const nativeComponent = hostServices(pi).nativeComponent ?? (<T>(value: T) => value);
  const t = tool as any;
  return { ...tool, ...(t.renderCall ? { renderCall: (...a: unknown[]) => nativeComponent(t.renderCall(...a)) } : {}), ...(t.renderResult ? { renderResult: (...a: unknown[]) => nativeComponent(t.renderResult(...a)) } : {}) } as RegisteredTool;
}

/** The report's model line (model-note.ts) under its row; the text itself must stay as pi-subagents wrote it. */
function withNoteRow<T extends Component | undefined>(row: T, m: { details?: unknown } | undefined, theme: Pick<Theme, "fg">): T | Container {
  const note = (m?.details as { modelNote?: unknown } | undefined)?.modelNote;
  if (!row || typeof note !== "string") return row;
  const rows = new Container(); rows.addChild(row); rows.addChild(new Text(theme.fg("dim", note), 1, 0));
  return rows;
}

export function toolsOnly(pi: ExtensionAPI, wake: ReturnType<typeof wakeAfterRestart> = send => send): ExtensionAPI {
  return new Proxy(pi, {
    get(target, property, receiver) {
      if (property === "registerCommand") return () => {};
      // A reload that stopped only a workflow wrapper is one quiet dim line, not a red ✗ (brook 11-09; moved from the patch).
      if (property === "registerMessageRenderer") return (type: string, render: Parameters<ExtensionAPI["registerMessageRenderer"]>[1]) => {
        const shown = (m: any, o: any, theme: any) => {
          const line = reattachedLine(m?.details);
          if (!line) {
            const component = render(m, o, theme);
            return withNoteRow(hostServices(target).nativeComponent?.(component) ?? component, m, theme);
          }
          // brook 12-04: the line names the workflow run; Ctrl+O shows the notice itself (children, receipt, new run).
          const run = String(m.details.workflowRunId ?? m.details.runs?.[0]?.workflowRunId ?? "").slice(0, 8);
          const head = theme.fg("dim", `${m.details.agent ?? "workflow"}${run ? ` ${run}` : ""} ${line}`);
          return new Text(o.expanded ? `${head}\n\n${theme.fg("dim", typeof m.content === "string" ? m.content.replace(/\*\*/g, "") : "")}` : head, 0, 0);
        };
        return registerRenderer(target, type, shown);
      };
      // brook 11-14: upstream rows read like native Pi (no "·", "ctrl+o to expand"): core/native-text.ts.
      if (property === "registerTool") return (tool: RegisteredTool) => boundedSubagentTool(target, nativeRendered(target, tool));
      // /talk (brook 11-08): subagent completion/failure notices wait while talk mode is on, like job reports.
      // brook 11-09: a quiet completion (hidden upstream) still reaches the model, so it is shown as an injection row.
      if (property === "sendMessage") {
        const send = wake(visibleSubagentSend(talkVia(target)));
        return ((m, o) => send(withModelNote(m), o)) as ExtensionAPI["sendMessage"];
      }
      // Upstream widgets cache rendered lines per 1s frame; animate them at pi's spinner cadence.
      if (property === "on") return (event: string, handler: (e: unknown, ctx: unknown) => unknown) =>
        target.on(event as Parameters<ExtensionAPI["on"]>[0], ((e: unknown, ctx: ExtensionContext) => {
          const run = () => handler(e, withFleetLine(withAnimatedSubagentWidgets(ctx, target)));
          return event === "session_start" ? hidingTold(ctx.sessionManager, run) : run();
        }) as Parameters<ExtensionAPI["on"]>[1]);
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export default function (pi: ExtensionAPI) {
  // brook 11-17: a Node upgrade deleted the Node this Pi started with; upstream's parallel launcher reused that dead path
  // (spawn ENOENT). When it is gone, launch helpers with the `pi` on PATH instead.
  if (!existsSync(process.execPath)) process.env.PI_SUBAGENT_PI_BINARY ??= "pi";
  process.env.PI_SUBAGENT_MAX_DEPTH ??= "1";
  if (process.env.PI_SUBAGENT_CHILD === "1") registerChild(pi); // pi-subagents itself registers nothing in a child
  quietSubagentAttention(); // before pi-subagents reads its config.json
  const restarted = takeSubagentOwner(); // before pi-subagents makes a new id
  const api = toolsOnly(pi, wakeAfterRestart(pi, restarted));
  registerSubagents(api);
  registerLsp(api);
  registerSubagentLines(pi);
  pi.on("session_start", () => ensureSubagentActive(pi));
}

/** Phi draws the subagent lines (upstream asyncWidget is off): on every jobs change and once a second while any run. */
const LINE_TICK_MS = 1000; // the time-used column counts seconds
function subagentStrip(pi: ExtensionAPI) {
  const { stripValue, stripWidth } = hostPart<{ stripValue(id: string): string; stripWidth(id: string): number }>(pi, "subagents");
  return stripValue && stripWidth ? { stripValue, stripWidth } : undefined;
}

export function registerSubagentLines(pi: ExtensionAPI) {
  let ctx: any, ticking = 0;
  const draw = () => {
    if (!ctx) return;
    let sessionId: string | undefined;
    try { sessionId = ctx.sessionManager.getSessionFile() ?? ctx.sessionManager.getSessionId(); } catch { return; }
    const jobs = sessionJobs(sessionId);
    pi.events.emit(SUBAGENT_JOBS_SEEN, jobs); // empty too: the last finished run leaves the tracker (brook 11-10: a done run stayed "running")
    // Finished rows that still show (open-runs.ts) are drawn too; only live ones count and get checks.
    let shown: unknown[];
    try { renderWidget(ctx, shown = openJobs(sessionId, undefined, undefined, readKnobs()), (key, value) => setPart(pi, key, value), subagentStrip(pi)); } catch { return; }
    const every = jobs.length || shown.length ? LINE_TICK_MS : 0; // finished rows leave on their own clock (open-runs.ts)
    // brook 11-20 (one spinner): the 1 s data tick rides the shared screen tick (shared/screen-tick.ts), no own interval.
    if (every !== ticking) { if (every) tickSubscribe("subagent-lines", { ms: every, fn: quietly(draw) }); else tickUnsubscribe("subagent-lines"); }
    ticking = every;
  };
  pi.on("session_start", (_e, c) => { ctx = c; forgetWidget(c); draw(); });
  // The parent session ending closes its open runs (a /reload keeps them).
  pi.on("session_shutdown", (e: any) => { if (e?.reason !== "reload") { const key = sessionKey(ctx); if (key) clearOpen(key); } if (ctx) forgetWidget(ctx); tickUnsubscribe("subagent-lines"); ticking = 0; ctx = undefined; });
  pi.events.on("subagent:jobs-changed", draw);
  pi.events.on(SUBAGENT_CHECKS_CHANGED, draw);
}
