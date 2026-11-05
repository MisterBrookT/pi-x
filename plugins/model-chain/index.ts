import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AUTO_KEY } from "../core/model-auto.ts";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { CONTEXT_LIMIT, capContext, installContextCap, overLimit } from "../core/context-cap.ts";
export { CONTEXT_LIMIT, capContext };
export const DEFAULT_CHAIN = ["pix-anthropic/claude-opus-5-5", "pix-codex/gpt-6.1-sol", "deepseek-official/deepseek-v4-pro"];
const allowed = new Set(["pix-anthropic", "anthropic", "pix-codex", "openai-codex", "deepseek-official"]);
export function config(env = process.env) {
  let saved: any = {}; try { saved = JSON.parse(readFileSync(join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "model-chain.json"), "utf8")); } catch {}
  const chain = env.PIX_MODEL_CHAIN ? env.PIX_MODEL_CHAIN.split(",") : saved.chain ?? DEFAULT_CHAIN;
  if (!Array.isArray(chain) || chain.length !== 3 || chain.some((s: unknown) => typeof s !== "string" || !allowed.has(s.split("/")[0]!))) throw new Error("Invalid model chain: only Anthropic, Codex and deepseek-official are allowed");
  if (!/^(pix-anthropic|anthropic)\//.test(chain[0]) || !/^(pix-codex|openai-codex)\//.test(chain[1]) || !chain[2].startsWith("deepseek-official/")) throw new Error("Model chain order must be Anthropic, Codex, DeepSeek official");
  return { chain: chain as string[] };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|no Claude account ready|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
  pi.registerMessageRenderer?.("pix-model-chain", (m, _options, theme) => new Text(theme.fg("dim", String(m.content)), 0, 0));
  let settings = config(), exhausted = new Set<string>(), failed: { id: string; model: string; error: string } | undefined;
  let hops = 0, effective: any;
  let routeGeneration: unknown;
  const applyGlobalPreference = () => {
    let saved: any = {}; try { saved = JSON.parse(readFileSync(join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "model-chain.json"), "utf8")); } catch {}
    if (saved.preferClaudeGeneration !== undefined && saved.preferClaudeGeneration !== routeGeneration) {
      routeGeneration = saved.preferClaudeGeneration; effective = undefined; exhausted.clear();
    }
  };
  let restoreVisibility: (() => void) | undefined;
  pi.events?.on("pix:auto-model:query", (q: any) => { q.model = effective; });
  pi.registerVirtualModel?.({ provider: "pix-auto", id: "auto", name: "Auto", contextWindow: CONTEXT_LIMIT, thinkingLevels: ["off", "low", "medium", "high"],
    route(request, ctx) {
      applyGlobalPreference();
      const state = request.state as { effective?: string } | undefined;
      const candidate = effective ? key(effective) : routeGeneration !== undefined ? settings.chain[0] : state?.effective;
      const wanted = candidate && settings.chain.includes(candidate) ? candidate : settings.chain[0];
      const [provider, id] = wanted!.split("/");
      effective = ctx.modelRegistry.find(provider!, id!);
      if (effective) capContext(effective);
      if (!effective) throw new Error("Auto model unavailable");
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
    // Internal, version-tested adapter installed by scripts/apply-pi-picker-patch.mjs; not a public Pi API.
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
    effective = undefined; exhausted = new Set();
    const persisted = [...ctx.sessionManager.getBranch()].reverse().find((e: any) => e.type === "custom" && e.customType === "pix-model-route") as any;
    if (persisted?.data) {
      const [p, id] = String(persisted.data.effective).split("/");
      if (settings.chain.includes(persisted.data.effective)) effective = ctx.modelRegistry.find(p!, id!);
      exhausted = new Set((persisted.data.exhausted ?? []).filter((s: string) => settings.chain.includes(s)));
    }
    if (!effective && key(ctx.model) !== AUTO_KEY && settings.chain.includes(key(ctx.model))) effective = ctx.model;
    if (!effective) {
      const latest = [...ctx.sessionManager.getBranch()].reverse().find((e: any) => e.type === "message" && e.message?.role === "assistant" && settings.chain.includes(`${e.message.provider}/${e.message.model}`)) as any;
      const wanted = latest ? `${latest.message.provider}/${latest.message.model}` : settings.chain[0]!;
      const [p, id] = wanted.split("/"); effective = ctx.modelRegistry.find(p!, id!);
    }
    const auto = ctx.modelRegistry.find("pix-auto", "auto");
    if (auto) await pi.setModel(capContext(auto));
  });
  // Auto is the only choice. Mac Ctrl+P still cycles physical models; put the session back on Auto (route unchanged).
  pi.on("model_select", async (e, ctx) => {
    if (key(e.model) === AUTO_KEY) return;
    const auto = ctx.modelRegistry.find("pix-auto", "auto");
    if (auto) await pi.setModel(capContext(auto));
  });
  pi.on("session_shutdown", () => { restoreVisibility?.(); restoreVisibility = undefined; });
  pi.on("before_agent_start", () => { hops = 0; failed = undefined; });
  pi.events?.on("pix:auto-model:reset", () => {
    effective = undefined; exhausted.clear();
    pi.appendEntry("pix-model-route", { effective: settings.chain[0], exhausted: [] });
  });
  // Error turns ignore continuation at the low-level loop. Save the failed entry, then retry only at final settlement.
  pi.on("turn_end", (e, ctx) => {
    const m = e.message as any;
    if (m.role === "assistant" && m.stopReason === "error" && limited(m.errorMessage ?? "")) failed = { id: e.messageEntryId, model: key(effective ?? ctx.model), error: "limit" };
    else if (m.role === "assistant" && m.stopReason !== "error") failed = undefined;
  });
  pi.on("agent_before_settle", async (e, ctx) => {
    if (e.outcome !== "error" || !failed || hops >= settings.chain.length - 1) return;
    const f = failed; failed = undefined;
    const at = settings.chain.indexOf(f.model); if (at < 0) return;
    exhausted.add(f.model);
    for (let i = at + 1; i < settings.chain.length; i++) {
      const [provider, id] = settings.chain[i]!.split("/");
      const next = ctx.modelRegistry.find(provider!, id!);
      if (!next) continue;
      if (key(ctx.model) !== AUTO_KEY) { try { if (!(await pi.setModel(next))) continue; } catch { continue; } }
      effective = capContext(next);
      hops++;
      const text = `${f.model.split("/")[1]} limit hit, switched to ${id}`;
      // Persist the notice atomically with recovery; nextTurn messages need not flush before an error retry.
      // Omit just the failed assistant, never the user or any completed tool result. No prompt/send is repeated.
      return { entries: [{ type: "context_edit" as const, targetId: f.id, replacement: null }, { type: "custom" as const, customType: "pix-model-route", data: { effective: key(effective), exhausted: [...exhausted] } }, { type: "custom_message" as const, customType: "pix-model-chain", content: text, display: true }], continue: true };
    }
  });
}
