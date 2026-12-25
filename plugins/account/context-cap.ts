// Scoped models (enabledModels) read min(real window, CONTEXT_LIMIT), in main sessions and subagents alike.
// Providers return fresh model objects on every lookup, so mutating objects once does not last;
// this wraps the runtime's catalog lookup instead. INTERNAL: relies on ModelRegistry.runtime.models
// (plain fields in Pi 1.3/1.4). Footer, compaction and dispatch all resolve models through it.
// The number lives in the hub (brook 11-15: "base is 220k, codex and pi use it, claude use 1.5x"): hub/context.json,
// linked to <pi dir>/context-limit.json by `./hub setup`. Without the file: DEFAULT below.
import { PROVIDERS, bothNames, currentProvider } from "../shared/provider-ids.ts";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { agentHome } from "../shared/phi-home.ts";
export interface ContextPolicy { base: number; claudeMultiplier: number; overrides: Record<string, number> }
const DEFAULT: ContextPolicy = { base: 350_000, claudeMultiplier: 1, overrides: {} };
const limitFile = () => join(agentHome(), "context-limit.json");
const validLimit = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 1000;
export function parseContextPolicy(text: string): ContextPolicy {
  const v = JSON.parse(text);
  if (!v || !validLimit(v.base)) throw new Error("base must be an integer of at least 1000");
  const multiplier = Object.hasOwn(v, "claudeMultiplier") ? v.claudeMultiplier : 1;
  if (!Number.isFinite(multiplier) || multiplier <= 0) throw new Error("claudeMultiplier must be positive and finite");
  const overrides = Object.hasOwn(v, "overrides") ? v.overrides : {};
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides) || Object.entries(overrides).some(([k, n]) => !/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/.test(k) || !validLimit(n))) throw new Error("overrides must map provider/id to integer limits of at least 1000");
  return { base: v.base, claudeMultiplier: multiplier, overrides };
}
let cached: { file: string; stamp: string; value: ContextPolicy } | undefined;
function policy(): ContextPolicy {
  const file = limitFile(), stamp = mtime(file);
  if (cached?.file === file && cached.stamp === stamp) return cached.value;
  let value = cached?.file === file ? cached.value : DEFAULT;
  try { value = parseContextPolicy(readFileSync(file, "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") value = DEFAULT;
    else console.error(`${file}: ${(error as Error).message}; keeping the last valid context limit`);
  }
  cached = { file, stamp, value };
  return value;
}
export function contextLimit(model?: { provider?: string; id?: string }, p = policy()): number {
  // An override set for one name of a provider holds for its other name; the exact one first.
  return [model?.provider ?? "", ...bothNames(model?.provider ?? "")].map(name => p.overrides[`${name}/${model?.id}`]).find(n => n !== undefined) ?? p.base;
}
const WRAPPED = Symbol.for("phi.contextCap");
const GENERATION = Symbol("all-physical-context-cap");

const mtime = (f: string) => { try { return `${f}:${statSync(f).mtimeMs}`; } catch { return `${f}:missing`; } };
const shouldCap = (m: any, p = policy()) => (m?.contextWindow ?? 0) > contextLimit(m, p);

// Real windows by provider/id, kept the first time a model is seen: the catalog can hand out the same object the session
// holds, so after a cap is written in place the catalog no longer knows the real value.
// The real window also rides on the object a cap lowered in place: the catalog can hand out that same object, so after a
// cap neither it nor a stale map knows the true size (brook 11-22, found by the real-runtime test below the fix).
const OWN = Symbol.for("phi.contextCap.own");
const REAL: Map<string, number> = ((globalThis as any)[Symbol.for("phi.contextCap.real")] ??= new Map());
// Keep the largest seen: a long-lived process could first see a model already capped in place (220k) and keep that as
// "real", so a raised limit never applied (brook 11-22: fresh pi read 250k, his running sessions stayed at 220k).
const remember = (m: any) => { const k = `${m?.provider}/${m?.id}`; if (m && typeof m.contextWindow === "number" && m.contextWindow > (REAL.get(k) ?? 0)) REAL.set(k, m.contextWindow); };

export function capContext<T extends { contextWindow?: number }>(model: T): T {
  remember(model);
  if (shouldCap(model)) { (model as any)[OWN] = Math.max((model as any)[OWN] ?? 0, model.contextWindow!); model.contextWindow = contextLimit(model as { id?: string; provider?: string }); }
  // Auto is a virtual model whose window IS the limit (registered with the number of its time): follow it both ways,
  // or a raised limit (220k -> 250k) never reaches it, since the cap only lowers.
  else if (currentProvider((model as { provider?: string })?.provider ?? "") === PROVIDERS.auto.current) model.contextWindow = contextLimit(model as { id?: string; provider?: string });
  return model;
}
const capped = (m: any, p = policy()) => (remember(m), shouldCap(m, p) ? { ...m, contextWindow: contextLimit(m, p) } : m);

/** Wrap the catalog so every lookup is capped. Returns true when the wrap is in place.
 * The catalog object outlives /reload, and so did the first wrap with the limit it was built with (brook 11-14: the
 * footer still read 200k after the cap went to 220K). So the wrap is redone whenever its limit is not this one. */
const ORIG = Symbol.for("phi.contextCap.orig");
// brook 12-19: getModel returns one model (or undefined), the others a list. The getAvailable pair is async and reads the
// providers directly, past getModels; the model picker and the available list come from it.
const cappedAll = (list: unknown[]) => { const p = policy(); return list.map(m => capped(m, p)); };
const capResult = (r: unknown): unknown => r instanceof Promise ? r.then(capResult) : Array.isArray(r) ? cappedAll(r) : r ? capped(r) : r;
const wrap = (models: object, orig: (...a: unknown[]) => unknown) => (...a: unknown[]) => capResult(orig.apply(models, a));
export function installContextCap(registry: any): boolean {
  const models = registry?.runtime?.models;
  if (!models || typeof models.getModels !== "function") return false;
  if (models[WRAPPED] === GENERATION) return true;
  // brook 12-19: Pi's ModelRuntime also looks up one model with models.getModel(provider, id), past the list wraps.
  for (const name of ["getModels", "getAllModels", "getModel", "getAvailable", "getAllAvailable"] as const) {
    // Undo an earlier wrap: the kept original, or (a wrap from before originals were kept) the class's own method.
    const kept = models[ORIG]?.[name], proto = Object.getPrototypeOf(models)?.[name];
    if (typeof kept === "function") models[name] = kept;
    else if (models[WRAPPED] && Object.hasOwn(models, name) && typeof proto === "function") delete models[name];
    const orig = models[name];
    if (typeof orig !== "function") continue;
    (models[ORIG] ??= {})[name] = orig;
    models[name] = wrap(models, orig);
  }
  models[WRAPPED] = GENERATION;
  return true;
}

const REGISTER = Symbol.for("phi.contextCap.register");
/** Cap a runtime as soon as an extension registers a virtual model on it. chain.ts registers Auto, and Pi applies that before
 * it picks the session's model and before any session_start handler, on start, resume and /reload. Installing the cap in our
 * own session_start left the real windows (1M) readable for seconds (brook 12-24). Extensions get no runtime while they
 * load, hence the class; the original is kept so a /reload replaces this wrap instead of stacking on it. */
export function capAtRegistration(): void {
  const proto = ModelRuntime?.prototype as unknown as Record<PropertyKey, unknown> | undefined;
  const orig = proto?.[REGISTER] ?? proto?.registerVirtualModel;
  if (!proto || typeof orig !== "function") return; // session_start still installs it, late
  proto[REGISTER] = orig;
  proto.registerVirtualModel = function (this: unknown, ...a: unknown[]) { installContextCap({ runtime: this }); return orig.apply(this, a); };
}

/** Models not reporting the cap; empty when the cap works. */
export function overLimit(registry: any): string[] {
  const all: any[] = registry?.getAll?.() ?? [];
  return all.filter((m) => m.contextWindow > contextLimit(m)).map((m) => `${m.provider}/${m.id} ${m.contextWindow}`);
}

/** The model's real window from the unwrapped catalog, or undefined if not found. */
export function realWindow(registry: any, m: any): number | undefined {
  const models = registry?.runtime?.models, get = models?.[ORIG]?.getAllModels ?? models?.[ORIG]?.getModels;
  if (!m) return undefined;
  let fromCatalog: number | undefined;
  if (typeof get === "function") try { fromCatalog = get.apply(models).find((x: any) => x.provider === m.provider && x.id === m.id)?.contextWindow; } catch { /* none */ }
  const known = REAL.get(`${m.provider}/${m.id}`);
  const best = fromCatalog !== undefined ? (fromCatalog === m.contextWindow && m[OWN] ? m[OWN] : fromCatalog) : (m[OWN] ?? known ?? 0);
  return best > 0 ? best : undefined;
}

/** Put a session's model object back to what the catalog says: min(real, contextLimit()) if scoped, else real.
 * Repairs objects an older cap lowered or raised in place. */
export function refresh(m: any, registry?: any) {
  if (!m) return m;
  const real = realWindow(registry, m);
  if (real !== undefined) { m.contextWindow = real; delete m[OWN]; }
  return capContext(m);
}
