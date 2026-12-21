import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Text, truncateToWidth } from "@earendil-works/pi-tui";
import { todoStripLines } from "./todo-list.ts";
import { onStripChange, stripOn, stripValue, stripWidth } from "../shared/strip-registry.ts";
import { capWidth } from "../shared/strip-render.ts";
import { hostPart } from "../shared/host-services.ts";
import { Type } from "typebox";
import { createStateReminder } from "./state-reminder.ts";
import { injection } from "../shared/injection.ts";
import { BACKGROUND_JOB_END } from "../shared/background-state.ts";

/**
 * update_plan, shaped like Codex's tool (brook 11-10: "todo we also use update_plan, that's simpler way to understand",
 * "we can also add explanation"). Every call sends the whole plan; there are no ids, actions, nesting or owners.
 */
import { formatPlan, planFromResult, planPart, type PlanDetails, type PlanPart, type Step } from "./plan-state.ts";

/** What the Phi app lends this plugin (plugins/todo/host.ts): the one screen model, its widget order and summaries, and old `todo` results. */
export interface TodoHost {
  setScreenPart(key: "todo", part: PlanPart | undefined): void;
  setOrderedWidget(ui: unknown, key: string, content: unknown): void;
  nativeCallText(name: string, args: unknown, theme: unknown): string;
  planFromResult(toolName: string, details: unknown): Step[] | undefined;
}

export const fitTodoWidgetLines = (lines: string[], width: number): string[] =>
  lines.map(line => truncateToWidth(line, width, ""));

const validate = (plan: Step[]): Step[] => plan.map((s, i) => {
  const step = s.step?.trim();
  if (!step) throw new Error(`step ${i + 1} is empty`);
  const after = [...new Set(s.after ?? [])];
  for (const n of after) if (!Number.isInteger(n) || n < 1 || n > plan.length || n === i + 1) throw new Error(`step ${i + 1}: after ${n} must name another step, 1 to ${plan.length}`);
  return { step, status: s.status, ...(after.length ? { after } : {}), ...(s.job ? { job: s.job } : {}) };
});

const Params = Type.Object({
  explanation: Type.Optional(Type.String({ description: "One line on why the plan changed." })),
  plan: Type.Array(Type.Object({
    step: Type.String(),
    status: StringEnum(["pending", "in_progress", "completed"] as const),
    after: Type.Optional(Type.Array(Type.Integer(), { description: "Step numbers (1-based) that must finish first" })),
    job: Type.Optional(Type.String({ description: "Background job ID this step waits on; its end wakes you to update it" })),
  }), { description: "The whole plan, in order" }),
});

export default function (pi: ExtensionAPI) {
  let plan: Step[] = [];
  let enabled = true;
  let hasHistory = false;
  const host = () => hostPart<TodoHost>(pi, "todo");
  const reminder = createStateReminder(pi, "phi-todo-state", "todo reminder");
  // brook 11-09: the call and its result carry the plan. The full list is injected only after a compaction
  // (and a one-line note when tracking is turned off); job ends are one line each.
  const note = injection(pi, "phi-todo-state");
  const publishState = (beforeNextResponse = false) => {
    if (!hasHistory) return;
    const content = !enabled ? "Plan tracking is off. Earlier plan reminders are no longer current."
      : plan.length ? formatPlan(plan) : "No plan. The previous plan has been cleared.";
    reminder.publish(`[CURRENT PLAN]\n${content}`, !enabled ? "tracking off" : plan.length ? `plan, ${plan.filter(s => s.status !== "completed").length} open of ${plan.length}` : "plan cleared", beforeNextResponse);
  };
  const renderWidget = (ctx: ExtensionContext) => {
    // The Mac draws the same todo part every screen gets (the host's screen model, when there is one).
    const part = enabled ? planPart(plan) : undefined;
    const h = host();
    h.setScreenPart?.("todo", part);
    const setWidget = h.setOrderedWidget ?? ((ui: ExtensionContext["ui"], key: string, content: Parameters<ExtensionContext["ui"]["setWidget"]>[1]) => ui.setWidget?.(key, content));
    // brook 2026-11-22 (/strip): todo off hides it; "now" is one line, "3" the open rows capped at 3, "all" the list.
    if (!part || part.done >= part.total || !stripOn("todo")) return setWidget(ctx.ui, "phi-todo", undefined);
    setWidget(ctx.ui, "phi-todo", (_tui: unknown, theme: ExtensionContext["ui"]["theme"]) => ({
      render: (width: number) => todoStripLines(part, stripValue("todo"), capWidth(width, stripWidth("todo")), (tone, text) =>
        theme.fg(tone === "edge" ? "muted" : tone === "done" ? "success" : tone === "active" ? "accent" : "text", text), width),
      invalidate() {},
    }));
  };
  const restore = (ctx: ExtensionContext) => {
    plan = [];
    hasHistory = false;
    reminder.restore(ctx);
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "toolResult") continue;
      // A thrown tool error has empty details; restore only from a complete snapshot.
      const found = (host().planFromResult ?? planFromResult)(entry.message.toolName, entry.message.details);
      if (found) { hasHistory = true; plan = structuredClone(found); }
    }
    renderWidget(ctx);
  };
  const apply = (next: Step[], explanation: string | undefined, ctx: ExtensionContext) => {
    const checked = validate(next);
    // #154: rewrites that drop done steps made the strip read 0/9 while work had moved on. Say so in the result.
    const doneCount = (p: Step[]) => p.filter(s => s.status === "completed").length;
    const lost = plan.length && doneCount(plan) < plan.length && checked.length ? doneCount(plan) - doneCount(checked) : 0;
    plan = checked;
    hasHistory = true;
    renderWidget(ctx);
    const warn = lost > 0 ? `Note: ${lost} completed steps were dropped; keep them as completed so the count stays true (ignore if this is a new task).` : "";
    const text = [explanation?.trim(), plan.length ? formatPlan(plan) : "Plan cleared", warn].filter(Boolean).join("\n");
    return { content: [{ type: "text" as const, text }], details: { plan: structuredClone(plan), ...(explanation?.trim() ? { explanation: explanation.trim() } : {}) } as PlanDetails };
  };
  pi.on("session_start", (_e, ctx) => { enabled = true; restore(ctx); onStripChange("todo", () => renderWidget(ctx)); });
  pi.on("session_tree", (_e, ctx) => restore(ctx));
  // A step waiting on a background job goes stale the moment the job ends.
  pi.events.on(BACKGROUND_JOB_END, (data: unknown) => {
    const end = data as { id?: string; state?: string };
    const waiting = plan.map((s, i) => [s, i + 1] as const).filter(([s]) => s.job === end?.id && s.status !== "completed");
    if (!enabled || !waiting.length) return;
    const steps = waiting.map(([s, n]) => `step ${n} (${s.step})`).join(", ");
    note({ kind: "todo reminder", summary: `job ${end.id} ${end.state}, update ${steps}`, text: `Job ${end.id} ${end.state}: update ${steps}`, passive: true }, { deliverAs: "steer" });
  });
  pi.on("session_compact", (_event, ctx) => { reminder.restore(ctx); publishState(true); });
  // Pi's own call line: the tool name, then the one-line explanation.
  const planCall = (args: { explanation?: string }, theme: Theme) => theme.fg("toolTitle", theme.bold("update_plan")) + (args?.explanation ? " " + theme.fg("accent", String(args.explanation).replace(/\s+/g, " ").trim().slice(0, 120)) : "");
  pi.registerTool({
    name: "update_plan",
    label: "Plan",
    description: "Update the task plan. Send the whole plan each call, with an optional one-line explanation.",
    promptSnippet: "Track the plan for multi-step work",
    promptGuidelines: [
      "Send the whole plan each call. Mark a step completed and the next one in_progress in the same call. Update it when the approach changes, with a one-line explanation. Keep completed steps in the plan until the work is done.",
    ],
    parameters: Params,
    async execute(_id, p, _signal, _update, ctx) { return apply(p.plan as Step[], p.explanation, ctx); },
    renderCall(args, theme) { return new Text(host().nativeCallText?.("update_plan", args, theme) ?? planCall(args, theme), 0, 0); },
    renderResult(r, _options, theme, context) {
      const t = r.content[0];
      return new Text(theme.fg(context.isError ? "error" : "muted", t?.type === "text" ? t.text : ""), 0, 0);
    },
  });
  pi.registerCommand("todo", {
    description: "Show or toggle plan tracking: /todo [on|off]",
    getArgumentCompletions: (prefix) => {
      const options = [
        { value: "on", label: "on", description: "Enable plan tracking" },
        { value: "off", label: "off", description: "Disable plan tracking" },
      ].filter(option => option.value.startsWith(prefix));
      return options.length ? options : null;
    },
    handler: async (rawArgs, ctx) => {
      const action = rawArgs.trim().toLowerCase();
      if (action === "on" || action === "off") {
        enabled = action === "on";
        const active = new Set(pi.getActiveTools());
        if (enabled) active.add("update_plan"); else { active.delete("update_plan"); }
        pi.setActiveTools([...active]);
        if (!enabled) publishState();
        renderWidget(ctx);
        ctx.ui.notify(`plan ${action}`, "info");
        return;
      }
      if (action) { ctx.ui.notify("Usage: /todo [on|off]", "error"); return; }
      ctx.ui.notify(`${enabled ? "plan is on" : "plan is off"}\n${plan.length ? formatPlan(plan) : "No plan"}`, "info");
    },
  });
}
