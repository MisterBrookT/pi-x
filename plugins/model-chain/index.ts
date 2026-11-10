import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AUTO_KEY } from "../core/model-auto.ts";
import { currentRoute, descendFrom, readRoute, routeKey } from "./route.ts";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { CONTEXT_LIMIT, capContext, installContextCap, overLimit } from "./context-cap.ts";
export { CONTEXT_LIMIT, capContext };
export const DEFAULT_CHAIN = ["pix-anthropic/claude-opus-5-5", "pix-codex/gpt-6.1-sol", "deepseek-official/deepseek-v4-pro"];
const allowed = new Set(["pix-anthropic", "anthropic", "pix-codex", "openai-codex", "deepseek-official"]);
export function config(override?: string[]) {
  let saved: any = {}; try { saved = JSON.parse(readFileSync(join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "model-chain.json"), "utf8")); } catch {}
  const chain = override ?? saved.chain ?? DEFAULT_CHAIN;
  if (!Array.isArray(chain) || chain.length !== 3 || chain.some((s: unknown) => typeof s !== "string" || !allowed.has(s.split("/")[0]!))) throw new Error("Invalid model chain: only Anthropic, Codex and deepseek-official are allowed");
  if (!/^(pix-anthropic|anthropic)\//.test(chain[0]) || !/^(pix-codex|openai-codex)\//.test(chain[1]) || !chain[2].startsWith("deepseek-official/")) throw new Error("Model chain order must be Anthropic, Codex, DeepSeek official");
  return { chain: chain as string[] };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
  pi.registerMessageRenderer?.("pix-model-chain", (m, _options, theme) => new Text(theme.fg("dim", String(m.content)), 0, 0));
  // One global route (route.ts, $PIX_HOME/route.json) for every session; no per-session effective/exhausted state (brook 11-09).
  let settings = config(), failed: { id: string; route: string } | undefined;
  let hops = 0, effective: any, pendingNotice: string | undefined;
  const resolve = (registry: any) => {
    const { route, changed } = currentRoute(settings.chain);
    if (changed) pendingNotice = changed;
    const m = registry.find(route.provider, route.model);
    if (m) effective = capContext(m);
    return route;
  };
  let restoreVisibility: (() => void) | undefined;
  pi.events?.on("pix:auto-model:query", (q: any) => { q.model = effective; });
  pi.registerVirtualModel?.({ provider: "pix-auto", id: "auto", name: "Auto", contextWindow: CONTEXT_LIMIT, thinkingLevels: ["off", "low", "medium", "high"],
    route(request, ctx) {
      resolve(ctx.modelRegistry);
      if (!effective) throw new Error("Auto model unavailable");
      if (pendingNotice) { const content = pendingNotice; pendingNotice = undefined; pi.sendMessage?.({ customType: "pix-model-chain", content, display: true }, { triggerTurn: false }); }
      return { model: effective, thinkingLevel: request.thinkingLevel, state: { effective: key(effective) } };
    }
  });
  pi.on("session_start", async (_e, ctx) => {
    settings = config();
    // Providers hand out fresh model objects per lookup; wrap the catalog so footer, compaction and dispatch all see <=200K.
    const wrapped = installContextCap(ctx.modelRegistry);
    if (ctx.model) capContext(ctx.model);
    const over = overLimit(ctx.modelRegistry);
    if (!wrapped || over.length) ctx.ui?.notify?.(`Context cap not applied: ${wrapped ? over.slice(0, 3).join(", ") : "Pi model catalog shape changed"}`, "warning");
    restoreVisibility?.();
    // Optional Pi runtime hook (no longer patched in): when present, the picker lists only Auto. enabledModels ["pix-auto/auto"] and the model_select snap-back below cover stock Pi.
    const runtime = (ctx.modelRegistry as any).runtime;
    if (runtime) {
      const previous = runtime.getVisibleModels;
      const visible = () => {
        const auto = ctx.modelRegistry.find("pix-auto", "auto");
        return auto ? [{ ...auto, name: `Auto (${effective?.name ?? effective?.id ?? "model pending"})` }] : [];
      };
      runtime.getVisibleModels = visible;
      restoreVisibility = () => { if (runtime.getVisibleModels === visible) { if (previous === undefined) delete runtime.getVisibleModels; else runtime.getVisibleModels = previous; } };
    }
    resolve(ctx.modelRegistry); pendingNotice = undefined;
    // A helper child runs the model it was launched with; snapping it to Auto failed pi-subagents' model check (brook 11-10).
    if (process.env.PI_SUBAGENT_CHILD) return;
    const auto = ctx.modelRegistry.find("pix-auto", "auto");
    if (auto) await pi.setModel(capContext(auto));
  });
  // Auto is the only choice. Mac Ctrl+P still cycles physical models; put the session back on Auto (route unchanged).
  pi.on("model_select", async (e, ctx) => {
    if (key(e.model) === AUTO_KEY || process.env.PI_SUBAGENT_CHILD) return;
    const auto = ctx.modelRegistry.find("pix-auto", "auto");
    if (auto) await pi.setModel(capContext(auto));
  });
  pi.on("session_shutdown", () => { restoreVisibility?.(); restoreVisibility = undefined; });
  pi.on("before_agent_start", () => { hops = 0; failed = undefined; });
  // Error turns ignore continuation at the low-level loop. Save the failed entry, then retry only at final settlement.
  pi.on("turn_end", (e, ctx) => {
    const m = e.message as any;
    if (m.role === "assistant" && m.stopReason === "error" && limited(m.errorMessage ?? "")) { const r = readRoute() ?? resolve(ctx.modelRegistry); failed = { id: e.messageEntryId, route: routeKey(r) }; }
    else if (m.role === "assistant" && m.stopReason !== "error") failed = undefined;
  });
  pi.on("agent_before_settle", async (e, ctx) => {
    if (e.outcome !== "error" || !failed || hops >= settings.chain.length + 3) return;
    const f = failed; failed = undefined;
    // Only a real quota error of the current account moves the route, and only from the snapshot that failed.
    const { route, changed } = descendFrom(settings.chain, f.route, "quota: limit error");
    if (routeKey(route) === f.route) return;
    const next = ctx.modelRegistry.find(route.provider, route.model);
    if (!next) return;
    if (key(ctx.model) !== AUTO_KEY) { try { if (!(await pi.setModel(next))) return; } catch { return; } }
    effective = capContext(next); hops++; pendingNotice = undefined;
    const text = changed ?? `switched to ${route.model}`;
    // Omit just the failed assistant, never the user or any completed tool result. No prompt/send is repeated.
    return { entries: [{ type: "context_edit" as const, targetId: f.id, replacement: null }, { type: "custom" as const, customType: "pix-model-route", data: { effective: key(effective), route } }, { type: "custom_message" as const, customType: "pix-model-chain", content: text, display: true }], continue: true };
  });
}
