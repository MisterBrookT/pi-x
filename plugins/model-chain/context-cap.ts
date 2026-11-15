// Set scoped models (enabledModels, real window >= 200K) to CONTEXT_LIMIT, in main sessions and subagents alike.
// brook 11-14: "set the model context for 220K, (for all, in the pix constant), and apply to all", then "all model goes
// to 220k": every model reads exactly CONTEXT_LIMIT, smaller real windows (200K) included.
// Providers return fresh model objects on every lookup, so mutating objects once does not last;
// this wraps the runtime's catalog lookup instead. INTERNAL: relies on ModelRegistry.runtime.models
// (plain fields in Pi 1.3/1.4). Footer, compaction and dispatch all resolve models through it.
// The number lives in the hub (brook 11-15: "base is 220k, codex and pi use it, claude use 1.5x"): hub/context.json,
// linked to <pi dir>/context-limit.json by `./hub setup`. Fallback 220K if the file is missing or bad.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
export function readContextLimit(file = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "context-limit.json")): number {
  try {
    const base = JSON.parse(readFileSync(file, "utf8")).base;
    if (Number.isFinite(base) && base >= 1000) return Math.floor(base);
  } catch { /* fallback */ }
  return 220_000;
}
export const CONTEXT_LIMIT = readContextLimit();
const WRAPPED = Symbol.for("pix.contextCap");

// brook 11-15: "for smaller than 200k, no need to set ... only for scoped model". So the cap touches a model only when it
// is in the picker scope (settings.json enabledModels) and its real window is at least MIN_WINDOW; others keep their own.
export const MIN_WINDOW = 200_000;
let scope = new Set<string>();
export function loadScope(file = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "settings.json")): Set<string> {
  try {
    const e = JSON.parse(readFileSync(file, "utf8")).enabledModels;
    scope = new Set(Array.isArray(e) ? e.filter((x: unknown) => typeof x === "string") : []);
  } catch { scope = new Set(); }
  return scope;
}
loadScope();
export const setScope = (ids: Iterable<string>) => { scope = new Set(ids); };
const glob = (p: string, key: string) => { const [head, ...rest] = p.split("*"); if (!rest.length) return p === key;
  let i = head!.length; if (!key.startsWith(head!)) return false;
  for (const part of rest) { const j = key.indexOf(part, i); if (j < 0) return false; i = j + part.length; }
  return p.endsWith("*") || key.endsWith(rest[rest.length - 1]!); };
const inScope = (m: any) => !!m && [...scope].some((p) => glob(p, `${m.provider}/${m.id}`));
export const shouldCap = (m: any) => inScope(m) && (m.contextWindow ?? 0) >= MIN_WINDOW;

export function capContext<T extends { contextWindow?: number }>(model: T): T {
  if (shouldCap(model)) model.contextWindow = CONTEXT_LIMIT;
  return model;
}
const capped = (m: any) => (shouldCap(m) && m.contextWindow !== CONTEXT_LIMIT ? { ...m, contextWindow: CONTEXT_LIMIT } : m);

/** Wrap the catalog so every lookup is capped. Returns true when the wrap is in place.
 * The catalog object outlives /reload, and so did the first wrap with the limit it was built with (brook 11-14: the
 * footer still read 200k after the cap went to 220K). So the wrap is redone whenever its limit is not this one. */
const ORIG = Symbol.for("pix.contextCap.orig");
export function installContextCap(registry: any): boolean {
  loadScope();
  const models = registry?.runtime?.models;
  if (!models || typeof models.getModels !== "function") return false;
  if (models[WRAPPED] === CONTEXT_LIMIT) return true;
  for (const name of ["getModels", "getAllModels"] as const) {
    // Undo an earlier wrap: the kept original, or (a wrap from before originals were kept) the class's own method.
    const kept = models[ORIG]?.[name], proto = Object.getPrototypeOf(models)?.[name];
    if (typeof kept === "function") models[name] = kept;
    else if (models[WRAPPED] && Object.hasOwn(models, name) && typeof proto === "function") delete models[name];
    const orig = models[name];
    if (typeof orig !== "function") continue;
    (models[ORIG] ??= {})[name] = orig;
    models[name] = (...a: any[]) => orig.apply(models, a).map(capped);
  }
  models[WRAPPED] = CONTEXT_LIMIT;
  return true;
}

/** Models not reporting the cap; empty when the cap works. */
export function overLimit(registry: any): string[] {
  const all: any[] = registry?.getAll?.() ?? [];
  return all.filter((m) => inScope(m) && m.contextWindow !== CONTEXT_LIMIT && m.contextWindow >= MIN_WINDOW).map((m) => `${m.provider}/${m.id} ${m.contextWindow}`);
}
