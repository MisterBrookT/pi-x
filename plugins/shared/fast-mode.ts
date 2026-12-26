// pi-x's own copy of phi's plugins/core/fast-mode.ts (2026-12-25): the same shared keys, so both see one state when phi is there.
import { kvGet, kvSet } from "./phidb.ts";
import { configParts } from "./config.ts";
import { currentKey, currentProvider } from "./provider-ids.ts";
export type FastModeTarget = "openai" | "anthropic" | "google";

const stateKey = Symbol.for("@brooktang/pi-x/fast-mode");
const fallbackKey = Symbol.for("@brooktang/pi-x/fast-mode-fallbacks");
const feedbackKey = Symbol.for("@brooktang/pi-x/fast-mode-feedback");
type FastModeGlobal = typeof globalThis & { [stateKey]?: boolean; [fallbackKey]?: Set<string>; [feedbackKey]?: Set<string> };

function modelKey(model: { provider?: string; id?: string }): string {
  return `${currentProvider(model.provider ?? "")}/${model.id ?? ""}`;
}

export function isFastModeEnabled(): boolean {
  return (globalThis as FastModeGlobal)[stateKey] === true;
}

export function setFastModeEnabled(value: boolean): void {
  (globalThis as FastModeGlobal)[stateKey] = value;
  if (!value) (globalThis as FastModeGlobal)[fallbackKey]?.clear();
}

// brook 11-14: a synced pick to Opus 5.5 showed "fast" in sessions that had not yet sent a request. A model Anthropic
// rejected for fast mode is shared through phi.db kv "fast-fallbacks" (brook 11-20), so every session's footer agrees at once.
function sharedFallbacks(): string[] { const v = kvGet("fast-fallbacks", []); return Array.isArray(v) ? v.map(k => currentKey(String(k))) : []; }
function writeShared(keys: string[]): void { try { kvSet("fast-fallbacks", keys); } catch { /* local set still holds it */ } }

export function recordFastModeFallback(model: { provider?: string; id?: string }): void {
  const state = globalThis as FastModeGlobal;
  const key = modelKey(model);
  const shared = sharedFallbacks();
  if (!shared.includes(key)) writeShared([...shared, key]);
  if (!state[fallbackKey]) state[fallbackKey] = new Set();
  if (!state[feedbackKey]) state[feedbackKey] = new Set();
  state[fallbackKey].add(key);
  state[feedbackKey].add(key);
}

export function consumeFastModeFallbackFeedback(model: { provider?: string; id?: string }): boolean {
  const pending = (globalThis as FastModeGlobal)[feedbackKey];
  return pending?.delete(modelKey(model)) === true;
}

export function clearFastModeFallbacks(): void {
  const state = globalThis as FastModeGlobal;
  try { kvSet("fast-fallbacks", []); } catch {}
  state[fallbackKey]?.clear();
  state[feedbackKey]?.clear();
}

export function fastModeFellBack(model: { provider?: string; id?: string }): boolean {
  const key = modelKey(model);
  return (globalThis as FastModeGlobal)[fallbackKey]?.has(key) === true || sharedFallbacks().includes(key);
}

export function fastModeTarget(model: { provider?: string; api?: string } | undefined): FastModeTarget | undefined {
  if (!model) return undefined;
  // A provider plugin names its own fast target (fastProviders in its config part).
  const name = currentProvider(model.provider ?? ""), own = configParts.find(p => p.fastProviders?.[name])?.fastProviders?.[name];
  if ((model.provider === "anthropic" || own === "anthropic") && model.api === "anthropic-messages") return "anthropic";
  if (model.provider === "google" && model.api === "google-generative-ai") return "google";
  if (model.provider === "openai" || model.provider === "openai-codex") return "openai";
  return undefined;
}

export function fastModeActiveFor(model: { provider?: string; api?: string; id?: string } | undefined): boolean {
  if (!isFastModeEnabled() || !model || fastModeFellBack(model)) return false;
  const target = fastModeTarget(model);
  if (target !== "anthropic") return target !== undefined;
  return fastClaude(model.id);
}

export function applyFastMode(payload: unknown, target: FastModeTarget): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  if (target === "anthropic") return { ...payload, speed: "fast" };
  if (target === "google") {
    const current = payload as Record<string, unknown>;
    const config = current.config && typeof current.config === "object" && !Array.isArray(current.config)
      ? current.config as Record<string, unknown>
      : {};
    return { ...current, config: { ...config, serviceTier: "priority" } };
  }
  return { ...payload, service_tier: "priority" };
}

export function addAnthropicFastBeta(headers: Record<string, string | null>): void {
  const name = Object.keys(headers).find((key) => key.toLowerCase() === "anthropic-beta") ?? "anthropic-beta";
  const current = headers[name] ?? "";
  const beta = "fast-mode-2026-02-01";
  if (!current.split(",").map((value) => value.trim()).includes(beta)) {
    headers[name] = current ? `${current},${beta}` : beta;
  }
}

/** Anthropic fast mode: Opus 4.8 and newer, Fable 5.2 and newer (by family and version, so new releases work unchanged). */
function fastClaude(id: string | undefined): boolean {
  const m = /^claude-(opus|fable)-(\d+)(?:-(\d+))?$/.exec(id ?? "");
  if (!m) return false;
  const v = Number(m[2]) * 100 + Number(m[3] ?? 0);
  return m[1] === "opus" ? v >= 408 : v >= 502;
}
