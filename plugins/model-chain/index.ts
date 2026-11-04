import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const DEFAULT_CHAIN = ["pix-anthropic/claude-opus-5-5", "pix-codex/gpt-6.1-sol", "deepseek-official/deepseek-v4-pro"];
const allowed = new Set(["pix-anthropic", "anthropic", "pix-codex", "openai-codex", "deepseek-official"]);
export function config(env = process.env) {
  let saved: any = {}; try { saved = JSON.parse(readFileSync(join(homedir(), ".pix/model-chain.json"), "utf8")); } catch {}
  const chain = env.PIX_MODEL_CHAIN ? env.PIX_MODEL_CHAIN.split(",") : saved.chain ?? DEFAULT_CHAIN;
  if (!Array.isArray(chain) || chain.length !== 3 || chain.some((s: unknown) => typeof s !== "string" || !allowed.has(s.split("/")[0]!))) throw new Error("Invalid model chain: only Anthropic, Codex and deepseek-official are allowed");
  if (!/^(pix-anthropic|anthropic)\//.test(chain[0]) || !/^(pix-codex|openai-codex)\//.test(chain[1]) || !chain[2].startsWith("deepseek-official/")) throw new Error("Model chain order must be Anthropic, Codex, DeepSeek official");
  return { chain: chain as string[], cooldownMs: Math.max(60_000, Number(saved.cooldownMs) || 15 * 60_000) };
}
export const limited = (text: string) => /\b429\b|rate.?limit|quota.{0,30}(exhaust|exceed)|usage limit|account.{0,30}left\s*[=:]\s*0\b|insufficient.{0,10}(balance|credit)/i.test(text);
export const key = (m: any) => `${m?.provider}/${m?.id}`;

export default function modelChain(pi: ExtensionAPI) {
  pi.registerMessageRenderer?.("pix-model-chain", (m, _options, theme) => new Text(theme.fg("dim", String(m.content)), 0, 0));
  let settings = config(), cooling = new Map<string, number>(), failed: { id: string; model: string; error: string } | undefined;
  let hops = 0, owned = false;
  pi.on("session_start", () => { settings = config(); });
  pi.on("before_agent_start", async (_e, ctx) => {
    hops = 0; failed = undefined;
    const current = settings.chain.indexOf(key(ctx.model));
    if (!owned || current <= 0) return;
    const higher = settings.chain.findIndex((m, i) => i < current && (cooling.get(m) ?? 0) <= Date.now());
    if (higher < 0) return;
    const [provider, id] = settings.chain[higher]!.split("/");
    const next = ctx.modelRegistry.find(provider!, id!);
    if (next) { try { if (await pi.setModel(next)) notice(`Trying ${id} again after its cooldown`); } catch { /* missing/expired credentials: stay on working fallback */ } }
  });
  // Error turns ignore continuation at the low-level loop. Save the failed entry, then retry only at final settlement.
  pi.on("turn_end", (e, ctx) => {
    const m = e.message as any;
    if (m.role === "assistant" && m.stopReason === "error" && limited(m.errorMessage ?? "")) failed = { id: e.messageEntryId, model: key(ctx.model), error: "limit" };
    else if (m.role === "assistant" && m.stopReason !== "error") failed = undefined;
  });
  pi.on("agent_before_settle", async (e, ctx) => {
    if (e.outcome !== "error" || !failed || hops >= settings.chain.length - 1) return;
    const f = failed; failed = undefined;
    const at = settings.chain.indexOf(f.model); if (at < 0) return;
    cooling.set(f.model, Date.now() + settings.cooldownMs);
    for (let i = at + 1; i < settings.chain.length; i++) {
      const [provider, id] = settings.chain[i]!.split("/");
      const next = ctx.modelRegistry.find(provider!, id!);
      if (!next) continue;
      try { if (!(await pi.setModel(next))) continue; } catch { continue; }
      hops++; owned = true;
      const text = `${f.model.split("/")[1]} limit hit, switched to ${id}`;
      // Persist the notice atomically with recovery; nextTurn messages need not flush before an error retry.
      // Omit just the failed assistant, never the user or any completed tool result. No prompt/send is repeated.
      return { entries: [{ type: "context_edit" as const, targetId: f.id, replacement: null }, { type: "custom_message" as const, customType: "pix-model-chain", content: text, display: true }], continue: true };
    }
  });
  function notice(text: string) { pi.sendMessage({ customType: "pix-model-chain", content: text, display: true }, { deliverAs: "nextTurn" }); }
}
