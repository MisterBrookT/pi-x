import { currentKey } from "../shared/provider-ids.ts";
import { hostPart, needsHost } from "../shared/host-services.ts";
import type { host } from "./host.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// brook 11-20: toggled by /fast (code-written), so phi.db kv "fast" (was ~/.pi/agent/phi-fast.json).
// brook 12-06 (config PR 2, item 7): the value is a plain boolean; the old {enabled} object is read once and rewritten.
const targetLabels = { openai: "OpenAI priority", anthropic: "Anthropic fast", google: "Google priority" } as const;

export default function (pi: ExtensionAPI) {
  const services = hostPart<ReturnType<typeof host>>(pi, "fast-mode");
  if (!services.fastModeTarget) {
    pi.registerCommand("fast", { description: "Fast mode availability", handler: async (_args, ctx) => ctx.ui.notify(needsHost("Fast mode", "provider request controls"), "warning") });
    return;
  }
  const { kvGet, kvSet, isRoleApply, registerCapabilityAction, addAnthropicFastBeta, applyFastMode, clearFastModeFallbacks, consumeFastModeFallbackFeedback, fastModeFellBack, fastModeActiveFor, fastModeTarget, isFastModeEnabled, setFastModeEnabled } = services as ReturnType<typeof host>;
  const loadPreference = () => {
    const v = kvGet<unknown>("fast", false);
    if (typeof v === "boolean") return v;
    const on = (v as { enabled?: unknown } | null)?.enabled === true;
    kvSet("fast", on);
    return on;
  };
  // brook 11-14: footers said "fast" while the session warned Opus 5.5 runs at normal speed. A rejection learned on a
  // request was wiped by every reload, so the footer said fast again until the next request. It now lasts the process
  // (turning fast mode off clears it).
  pi.on("session_start", async () => {
    try { setFastModeEnabled(loadPreference()); } catch { setFastModeEnabled(false); }
  });

  pi.on("message_end", (event, ctx) => {
    if (event.message.role === "assistant" && consumeFastModeFallbackFeedback({ provider: event.message.provider, id: event.message.model })) {
      ctx.ui.notify("Anthropic rejected fast mode; retried successfully at normal speed", "warning");
    }
  });

  pi.on("before_provider_headers", (event, ctx) => {
    if (fastModeActiveFor(ctx.model) && fastModeTarget(ctx.model) === "anthropic") addAnthropicFastBeta(event.headers);
  });

  pi.on("before_provider_request", (event, ctx) => {
    if (!fastModeActiveFor(ctx.model)) return;
    const target = fastModeTarget(ctx.model);
    if (target) return applyFastMode(event.payload, target);
  });

  // brook 12-20: the warning showed on every model switch (Auto routing and role re-picks fire model_select often). It is
  // said once per session per model, remembered as a session entry so /reload does not repeat it, and never for a switch
  // the user did not make (a role apply, a session restore). Requests already stop asking: fastModeActiveFor is false for a
  // model in the shared fallback list, so this is only the notice.
  const WARNED = "fast-mode-warned";
  pi.on("model_select", (event, ctx) => {
    if (!isFastModeEnabled() || fastModeTarget(event.model) !== "anthropic" || fastModeActiveFor(event.model)) return;
    if (isRoleApply() || (event as { source?: string }).source === "restore") return;
    const key = currentKey(`${event.model.provider}/${event.model.id}`);
    const said = (ctx.sessionManager?.getEntries?.() ?? []).some(e => e.type === "custom" && e.customType === WARNED && currentKey((e.data as { key?: string } | undefined)?.key ?? "") === key);
    if (said) return;
    try { pi.appendEntry(WARNED, { key }); } catch { /* still say it */ }
    ctx.ui.notify(fastModeFellBack(event.model) ? `Anthropic rejected fast mode for ${event.model.id}; using normal speed` : `${event.model.id} does not support Anthropic fast mode; using normal speed`, "warning");
  });

  // Fast mode is a /tool row (core/tool-panel.ts "fast"): /tool fast on|off|status.
  const report = (ctx: ExtensionContext) => {
    const target = fastModeTarget(ctx.model);
    const state = isFastModeEnabled() ? "on" : "off";
    const fallback = state === "on" && target === "anthropic" && !fastModeActiveFor(ctx.model);
    const detail = fallback ? " (unsupported by this model; using normal speed)" : target ? ` (${targetLabels[target]})` : "";
    ctx.ui.notify(`Fast mode is ${state}${detail}`, fallback ? "warning" : "info");
  };
  const turn = async (on: boolean, ctx: ExtensionContext) => {
    if (on && !fastModeTarget(ctx.model)) {
      ctx.ui.notify("Fast mode is unavailable for the current provider", "warning");
      return;
    }
    setFastModeEnabled(on);
    if (!on) clearFastModeFallbacks();
    try { kvSet("fast", on); }
    catch (error) {
      ctx.ui.notify(`Fast mode changed for this session but could not be saved: ${error instanceof Error ? error.message : String(error)}`, "error");
    }
    report(ctx);
  };
  registerCapabilityAction(pi, "fast", { verb: "on", description: "Enable priority processing", run: ctx => turn(true, ctx) });
  registerCapabilityAction(pi, "fast", { verb: "off", description: "Disable priority processing", run: ctx => turn(false, ctx) });
  registerCapabilityAction(pi, "fast", { verb: "status", description: "Show current fast-mode status", run: report });
}
