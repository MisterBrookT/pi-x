// Scoped models (enabledModels) read min(real window, CONTEXT_LIMIT), in main sessions and subagents alike.
// Providers return fresh model objects on every lookup, so mutating objects once does not last;
// this wraps the runtime's catalog lookup instead. INTERNAL: relies on ModelRegistry.runtime.models
// (plain fields in Pi 1.3/1.4). Footer, compaction and dispatch all resolve models through it.
// The number lives in the hub (brook 11-15: "base is 220k, codex and pi use it, claude use 1.5x"): hub/context.json,
// linked to <pi dir>/context-limit.json by `./hub setup`. Fallback 220K if the file is missing or bad.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { phiHome } from "../core/phi-home.ts";
import { formatEntry, readRoleModels } from "../shared/role-models.ts";
function readContextLimit(file = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "context-limit.json")): number {
  try {
    const base = JSON.parse(readFileSync(file, "utf8")).base;
    if (Number.isFinite(base) && base >= 1000) return Math.floor(base);
  } catch { /* fallback */ }
  return 220_000;
}
// brook 11-22 "i reload, still 220k": /reload reuses the loaded module, so a number read once at import never changed.
// Read it again whenever the file changes (mtime), so an edit applies on the next lookup, no restart.
const limitFile = () => join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "context-limit.json");
let cached: { key: string; value: number } | undefined;
export function contextLimit(): number {
  let key = "missing"; try { key = String(statSync(limitFile()).mtimeMs); } catch { /* fallback */ }
  if (cached?.key !== key) cached = { key, value: readContextLimit(limitFile()) };
  return cached.value;
}
const WRAPPED = Symbol.for("phi.contextCap");

// brook 11-15: "only for scoped model" and "minimal (maxcontext, 220k)": a scoped model (settings.json enabledModels) reads
// min(its real window, contextLimit()); never raised. Unscoped models keep their own window.
let scope = new Set<string>();
// brook 12-19: "Gemini Neon must cap at 400k like the other models": models chosen by role (<phi home>/models.yaml) are
// scoped too, ids without ':effort'. Only when the file exists (readRoleModels writes the defaults when missing, and a
// hermetic test must not get scope it never set); a bad file adds nothing.
const settingsFile = () => join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "settings.json");
const rolesFile = () => join(phiHome(), "models.yaml");
function roleScope(): string[] {
  try { statSync(rolesFile()); } catch { return []; }
  const { table, error } = readRoleModels();
  return error ? [] : Object.values(table).flat().map((m) => formatEntry({ provider: m.provider, id: m.id }));
}
export function loadScope(file = settingsFile()): Set<string> {
  let enabled: string[] = [];
  try {
    const e = JSON.parse(readFileSync(file, "utf8")).enabledModels;
    enabled = Array.isArray(e) ? e.filter((x: unknown) => typeof x === "string") : [];
  } catch { /* none */ }
  scope = new Set([...enabled, ...roleScope()]);
  return scope;
}
// brook 12-10 (model test, tests/account/flow-model-window-model): a scope edit reached a session only on its next pick or
// reload; turn edges kept the old scope. Re-read settings.json and models.yaml when either changed (mtime), like contextLimit().
let scopeKey = "";
const mtime = (f: string) => { try { return `${f}:${statSync(f).mtimeMs}`; } catch { return `${f}:missing`; } };
export function scopeFresh(file = settingsFile()): void {
  const key = `${mtime(file)}|${mtime(rolesFile())}`;
  if (key !== scopeKey) { scopeKey = key; loadScope(file); }
}
scopeFresh();
export const setScope = (ids: Iterable<string>) => { scope = new Set(ids); };
const glob = (p: string, key: string) => { const [head, ...rest] = p.split("*"); if (!rest.length) return p === key;
  let i = head!.length; if (!key.startsWith(head!)) return false;
  for (const part of rest) { const j = key.indexOf(part, i); if (j < 0) return false; i = j + part.length; }
  return p.endsWith("*") || key.endsWith(rest[rest.length - 1]!); };
const inScope = (m: any) => !!m && [...scope].some((p) => glob(p, `${m.provider}/${m.id}`));
const shouldCap = (m: any) => inScope(m) && (m.contextWindow ?? 0) > contextLimit();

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
  if (shouldCap(model)) { (model as any)[OWN] = Math.max((model as any)[OWN] ?? 0, model.contextWindow!); model.contextWindow = contextLimit(); }
  // Auto is a virtual model whose window IS the limit (registered with the number of its time): follow it both ways,
  // or a raised limit (220k -> 250k) never reaches it, since the cap only lowers.
  else if ((model as any)?.provider === "phi-auto") model.contextWindow = contextLimit();
  return model;
}
const capped = (m: any) => (remember(m), shouldCap(m) ? { ...m, contextWindow: contextLimit() } : m);

/** Wrap the catalog so every lookup is capped. Returns true when the wrap is in place.
 * The catalog object outlives /reload, and so did the first wrap with the limit it was built with (brook 11-14: the
 * footer still read 200k after the cap went to 220K). So the wrap is redone whenever its limit is not this one. */
const ORIG = Symbol.for("phi.contextCap.orig");
// brook 12-19: getModel returns one model (or undefined), the others a list; scope is re-read first (models.yaml edits).
const wrap = (models: object, name: string, orig: (...a: unknown[]) => any) => (...a: unknown[]) => {
  scopeFresh(); const r = orig.apply(models, a);
  return name === "getModel" ? (r ? capped(r) : r) : r.map(capped);
};
export function installContextCap(registry: any): boolean {
  loadScope();
  const models = registry?.runtime?.models;
  if (!models || typeof models.getModels !== "function") return false;
  if (models[WRAPPED] === contextLimit()) return true;
  // brook 12-19: Pi's ModelRuntime also looks up one model with models.getModel(provider, id), past the list wraps.
  for (const name of ["getModels", "getAllModels", "getModel"] as const) {
    // Undo an earlier wrap: the kept original, or (a wrap from before originals were kept) the class's own method.
    const kept = models[ORIG]?.[name], proto = Object.getPrototypeOf(models)?.[name];
    if (typeof kept === "function") models[name] = kept;
    else if (models[WRAPPED] && Object.hasOwn(models, name) && typeof proto === "function") delete models[name];
    const orig = models[name];
    if (typeof orig !== "function") continue;
    (models[ORIG] ??= {})[name] = orig;
    models[name] = wrap(models, name, orig);
  }
  models[WRAPPED] = contextLimit();
  return true;
}

/** Models not reporting the cap; empty when the cap works. */
export function overLimit(registry: any): string[] {
  const all: any[] = registry?.getAll?.() ?? [];
  return all.filter((m) => inScope(m) && m.contextWindow > contextLimit()).map((m) => `${m.provider}/${m.id} ${m.contextWindow}`);
}

/** The model's real window from the unwrapped catalog, or undefined if not found. */
export function realWindow(registry: any, m: any): number | undefined {
  const models = registry?.runtime?.models, get = models?.[ORIG]?.getAllModels ?? models?.[ORIG]?.getModels;
  if (!m) return undefined;
  let fromCatalog: number | undefined;
  if (typeof get === "function") try { fromCatalog = get.apply(models).find((x: any) => x.provider === m.provider && x.id === m.id)?.contextWindow; } catch { /* none */ }
  const known = REAL.get(`${m.provider}/${m.id}`);
  const best = Math.max(known ?? 0, fromCatalog ?? 0, m[OWN] ?? 0);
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
