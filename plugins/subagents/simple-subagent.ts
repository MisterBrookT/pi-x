import { pluginEligibility } from "../shared/model-scope.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { subagentRoles, subagentRoleGuidance } from "./subagent-policy.ts";
import { compactStatus } from "./open-runs.ts";
import { subagentKnobs } from "./defaults.ts";
import type { Job } from "./subagent-widget.ts";
import { familyOf } from "../account/route-decide.ts";
import { isAuto } from "../shared/auto-model.ts";
import { listed, pickForRole } from "../shared/role-models.ts";
import { sameProvider } from "../shared/provider-ids.ts";
import { childRoleBinding } from "../shared/session-role.ts";

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
/** @public used by tests via jiti */
export const simpleSubagentParameters = Type.Object({
  action: Type.Union(["start", "status", "steer", "stop", "close"].map(value => Type.Literal(value)), { description: "start: launches runs in the background. status: no id lists open runs, one line each; with id, the full detail. steer: a running run gets new guidance; a done or paused run resumes with the message. stop: pauses the run; steer continues it. close: removes the run from the open list (stops it if running); steer can still continue it." }),
  tasks: Type.Optional(Type.Array(Type.Object({
    agent: Type.Union(subagentRoles.map(role => Type.Literal(role))),
    task: Type.String({ minLength: 1, description: "Task and relevant context." }),
    model: Type.Optional(Type.String({ minLength: 1, description: "Optional model: any signed-in model (claude-sonnet-5-5, gemini-4-neon, provider/id). Default: the role's list in ~/.phi/models.yaml." })),
  }, { additionalProperties: false }), { minItems: 1,
    description: "For start: one task, or independent tasks to run in parallel. Available roles: worker and scout." })),
  worktree: Type.Optional(Type.Boolean({ description: "For start: isolate tasks in git worktrees (requires a clean working tree). Defaults to false." })),
  context: Type.Optional(Type.Union([Type.Literal("fresh"), Type.Literal("fork")], { description: "For start: fresh task-only context (default), or fork the parent conversation when needed." })),
  id: Type.Optional(Type.String({ minLength: 1, description: "Run ID returned by start (a unique prefix works for close). Required for steer/stop/close; omit for status to list open runs." })),
  message: Type.Optional(Type.String({ minLength: 1, description: "For steer: new guidance for a running run; a done or paused run resumes with it." })),
  index: Type.Optional(Type.Integer({ minimum: 0, description: "Optional zero-based child index for status or steer within a parallel run." })),
}, { additionalProperties: false });

/** @public used by tests via jiti */
export const simpleSubagentDescription = `Delegate tasks to child agents. A child has your system prompt, tools, permissions, plus its role lines.
Its model is the role's first signed-in model in ~/.phi/models.yaml (else yours); a task's model picks any signed-in model.
${subagentRoleGuidance}
Brief a worker with explicit file ownership (the files it may edit), tell it it is not alone in the codebase, and say what done means, and how to check it cheaply (npm test while working and at the end: the fast tests of the changed files, <= 10 s; npm run test:slow only when browser/hub/Pi/tmux tests matter here, one at a time machine-wide; never an unfiltered suite on this Mac). Give scouts specific, well-scoped questions; run independent ones in parallel and trust their answers.
Default: fresh context and shared cwd (uncommitted changes included); context:fork only when history is needed; worktree:true isolates (clean git tree; NOT merged automatically). never overlap writers in a shared cwd.
While it runs, the shared checks ask you to look at its direction, approach (efficiency) and progress.
Completion notifies this session; delegation does not grant permission. Stop and steer do not undo work already done. A run that finished OK leaves the open list once you have received its result; a failed, paused or stopped run stays until close. steer still continues a run that left.`;

/** The parent session a child copies: its model, effort and the models it could switch to. */
export type SubagentParent = { model: { provider: string; id: string }; thinking: string; knobs?: unknown; available: { provider: string; id: string }[] };

const normalized = (id: string) => id.toLowerCase().replace(/\./g, "-");

/** Auto over the child's role list, when Auto can send the role's pick: pi-subagents fails a child that changes its model, and
 * has no fallback of its own, but a virtual model may route each request anew. So a refused login or a limit moves it on. */
const autoFor = (pick: { provider: string; id: string }, available: SubagentParent["available"]) =>
  familyOf(`${pick.provider}/${pick.id}`) && available.find(isAuto);

/** brook 12-18: a child's model is the task's `model` (any signed-in model), else the role's list in ~/.phi/models.yaml,
 * else the parent's. Its effort: the entry's :thinking, else knobs.subagents.thinking (default low; `same` = the parent's). @public */
export function childModel(requested: string | undefined, parent: SubagentParent, agent?: string): string {
  let chosen: { provider: string; id: string; thinking?: string } = parent.model;
  if (requested !== undefined) {
    const slash = requested.indexOf("/"), prov = slash > 0 ? requested.slice(0, slash) : undefined;
    const wanted = normalized(slash > 0 ? requested.slice(slash + 1) : requested);
    const pool = [...parent.available, parent.model].filter(m => !prov || sameProvider(m.provider, prov));
    const hits = [...pool.filter(m => normalized(m.id) === wanted), ...pool.filter(m => normalized(m.id).endsWith(`-${wanted}`))];
    const match = hits.find(m => sameProvider(m.provider, parent.model.provider)) ?? hits[0];
    if (!match) throw new Error(`model ${requested} is not a signed-in model; e.g. ${[...new Set(parent.available.map(m => `${m.provider}/${m.id}`))].slice(0, 8).join(", ")}`);
    chosen = match;
  } else if (agent) {
    const pick = pickForRole(agent, parent.available);
    chosen = pick ? autoFor(pick, parent.available) ?? pick : parent.model;
  }
  chosen = listed(chosen, parent.available); // pi-subagents checks the child's model against the available list
  const knob = subagentKnobs(parent.knobs).thinking ?? "low";
  const thinking = chosen.thinking ?? (knob === "same" ? parent.thinking : knob);
  return `${chosen.provider}/${chosen.id}:${thinking}`;
}

/** The child's model, and under Auto the role whose list it routes over. */
function launchModel(requested: string | undefined, parent: SubagentParent, agent: string): { model: string; extensionBindings?: ReturnType<typeof childRoleBinding> } {
  const model = childModel(requested, parent, agent);
  return isAuto(model.split(":")[0]) ? { model, extensionBindings: childRoleBinding(agent) } : { model };
}

/** One child is a plain launch: its bindings go under `options`. */
const singleLaunch = ({ model, extensionBindings }: Partial<ReturnType<typeof launchModel>>) => ({ ...(model ? { model } : {}), ...(extensionBindings ? { options: { extensionBindings } } : {}) });

/** Translate a small public contract into the upstream executor's existing API. */
export function subagentRequest(params: unknown, parent?: SubagentParent): Record<string, unknown> {
  if (!params || typeof params !== "object") throw new Error("subagent arguments must be an object");
  const input: Record<string, unknown> = { ...params };
  const allowed = new Set(["action", "tasks", "worktree", "context", "id", "message", "index"]);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`Unsupported subagent field: ${key}`);
  const { action, tasks, worktree, context, id, message, index } = input;
  if (index !== undefined && (!Number.isInteger(index) || (index as number) < 0)) throw new Error("index must be a nonnegative integer");
  if (action === "start") {
    if (id !== undefined || message !== undefined || index !== undefined) throw new Error("start accepts only tasks, worktree, and context");
    if (worktree !== undefined && typeof worktree !== "boolean") throw new Error("worktree must be a boolean");
    if (context !== undefined && context !== "fresh" && context !== "fork") throw new Error("context must be fresh or fork");
    if (!Array.isArray(tasks) || !tasks.length) throw new Error("start requires at least one task");
    const children = tasks.map((task, i) => {
      if (!task || typeof task !== "object" || Array.isArray(task) || Object.keys(task).some(k => k !== "agent" && k !== "task" && k !== "model")) throw new Error("Each task accepts only agent, task and model");
      if (typeof task.agent !== "string" || !task.agent.trim() || typeof task.task !== "string" || !task.task.trim()) throw new Error("Each task requires nonempty agent and task");
      if (!subagentRoles.some(role => role === task.agent)) throw new Error("Available subagent roles: worker and scout");
      if (task.model !== undefined && (typeof task.model !== "string" || !parent)) throw new Error("model must be a model name, and needs a parent model");
      return { key: `task-${i + 1}`, agent: task.agent, task: task.task, ...(parent ? launchModel(task.model, parent, task.agent) : {}) };
    });
    if (children.length === 1) return { agent: children[0].agent, task: children[0].task, ...singleLaunch(children[0]), async: true, context: context ?? "fresh", ...(worktree === undefined ? {} : { worktree }) };
    // JSON serialization is deliberate: task text is data, never executable code.
    // pi-subagents 0.87 takes tool-call script text only as options.script (top-level workflowScript was removed).
    return { options: { script: `return await runs.all(${JSON.stringify(children)});` }, async: true,
      context: context ?? "fresh", ...(worktree === undefined ? {} : { worktree }) };
  }
  if (!["status", "steer", "stop", "close"].includes(action as string)) throw new Error("Use start, status, steer, stop, or close");
  if (tasks !== undefined || worktree !== undefined || context !== undefined) throw new Error("tasks, worktree, and context are only valid for start");
  if (id !== undefined && (typeof id !== "string" || !id.trim())) throw new Error("id must be nonempty");
  if (action !== "status" && !id) throw new Error(`${action} requires a run id`);
  if (action === "steer") {
    if (typeof message !== "string" || !message.trim()) throw new Error("steer requires a message");
    return { action: "steer", id, message, ...(index === undefined ? {} : { index }) };
  }
  if (message !== undefined) throw new Error("message is only valid for steer");
  if (action === "close") {
    if (index !== undefined) throw new Error("close closes the whole run; omit index");
    return { action: "close", id };
  }
  if (action === "stop") {
    if (index !== undefined) throw new Error("stop interrupts the whole run; omit index");
    return { action: "interrupt", id };
  }
  if (!id && index !== undefined) throw new Error("status index requires a run id");
  return id ? { action: "status", id, view: "transcript", ...(index === undefined ? {} : { index }) } : { action: "status", view: "fleet" };
}

/** parentModel: the model the parent really runs (Auto resolves to its routed model, brook 11-09). */
/** close: drop the run from the open list (brook 11-12); returns the closed id and whether it still runs, or undefined. */
export type CloseRun = (id: string) => { id: string; live: boolean } | undefined;
const doneSteer = (r: any) => r?.isError && Array.isArray(r.content) && r.content.some((c: any) => /is (complete|completed|failed|stopped|paused|partial) and cannot be steered/.test(c?.text ?? ""));
type Result = { isError?: boolean; content?: { type?: string; text?: string }[] };
const noInterrupt = (r: Result | undefined) => !!r?.isError && Array.isArray(r.content) && r.content.some(c => /Interrupt is unsupported for .*use stop instead/.test(c?.text ?? ""));
const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], ...(isError ? { isError } : {}), details: { mode: "management", results: [] } });

export function simplifySubagent(tool: Tool, parentThinking?: () => string, parentModel?: (selected: { provider: string; id: string }) => { provider: string; id: string } | undefined, closeRun?: CloseRun, listOpen?: () => Job[], knobs?: () => unknown): Tool {
  return {
    ...tool,
    parameters: simpleSubagentParameters,
    description: simpleSubagentDescription,
    promptSnippet: "Delegate tasks to other agents",
    promptGuidelines: ["Use subagents when delegation or parallel work would help."],
    // Old normalizers/renderers expect the old schema. Keep result rendering,
    // but use Pi's generic call rendering for the new arguments.
    prepareArguments: undefined,
    renderCall: undefined,
    async execute(callId, params, signal, update, ctx) {
      const selected = (ctx as any)?.model;
      const model = selected && (parentModel?.(selected) ?? selected);
      const parent = model && parentThinking ? { model, thinking: parentThinking(), knobs: knobs?.(), available: (await pluginEligibility((ctx as any).modelRegistry ?? {}, (ctx as any).scopedModels)).models } : undefined;
      const request = subagentRequest(params, parent);
      // brook 12-20: stop pauses a run (upstream interrupt); upstream refuses interrupt for a workflow (and external runs)
      // with "use stop instead", so those get upstream's stop. The real tool throws that refusal (finalizeToolResult).
      const pause = async (id: unknown) => {
        let r: Result;
        try { r = await tool.execute(callId, { action: "interrupt", id }, signal, update, ctx) as Result; }
        catch (error) { r = text(String((error as Error)?.message ?? error), true); if (!noInterrupt(r)) throw error; }
        return noInterrupt(r) ? tool.execute(callId, { action: "stop", id }, signal, update, ctx) : r;
      };
      if (request.action === "interrupt") return pause(request.id) as never;
      if (request.action === "close") {
        const hit = closeRun?.(request.id as string);
        if (!hit) return text(`No open subagent run ${request.id}.`, true) as never;
        if (hit.live) await pause(hit.id);
        return text(`Closed ${hit.id}${hit.live ? " (it was running; stopped)" : ""}.`) as never;
      }
      if (request.action === "status" && request.view === "fleet" && listOpen) return text(compactStatus(listOpen())) as never;
      // brook 11-12: steer continues a done or paused run: resume the child's session with the message.
      // The real upstream tool THROWS its "cannot be steered" error (finalizeToolResult); stand-ins may return isError.
      let result: any;
      try { result = await tool.execute(callId, request, signal, update, ctx); }
      catch (error) { if (request.action !== "steer" || !doneSteer(text(String((error as Error)?.message ?? error), true))) throw error; result = text(String((error as Error).message), true); }
      if (request.action === "steer" && doneSteer(result)) result = await tool.execute(callId, { action: "resume", id: request.id, message: request.message, ...(request.index === undefined ? {} : { index: request.index }) }, signal, update, ctx);
      const content = result?.content;
      if (!Array.isArray(content) || !content.some((c: any) => c?.type === "text" && quietStartText(c.text) !== c.text)) return result;
      return { ...result, content: content.map((c: any) => c?.type === "text" ? { ...c, text: quietStartText(c.text) } : c) };
    },
  };
}

/** phi (brook 11-10): no bg_wait; the tracker wakes the agent when the run ends. Replaces upstream's detached-run guidance. */
export function quietStartText(text: string): string {
  if (typeof text !== "string") return text;
  // brook 11-17: drop upstream's per-start "Run fan-out: 1/64 used" line; it reads like a Mac-wide count and never changes.
  text = text.replace(/^Run fan-out: [^\n]*\n/, "");
  return text.replace(/\n\n(Detached\. Return control now:[^\n]*(\nOne-shot check:[^\n]*)?|Detached non-interactive run:[^\n]*)$/, "\n\nRunning in the background; its result will wake you. Do other work or yield.");
}
