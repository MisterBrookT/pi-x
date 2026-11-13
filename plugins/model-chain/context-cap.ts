// Cap every model's context window at CONTEXT_LIMIT, in main sessions and subagents alike.
// brook 11-14: "set the model context for 220K, (for all, in the pix constant), and apply to all." A model whose
// real window is smaller (200K) keeps its own.
// Providers return fresh model objects on every lookup, so mutating objects once does not last;
// this wraps the runtime's catalog lookup instead. INTERNAL: relies on ModelRegistry.runtime.models
// (plain fields in Pi 1.3/1.4). Footer, compaction and dispatch all resolve models through it.
export const CONTEXT_LIMIT = 220_000;
const WRAPPED = Symbol.for("pix.contextCap");

export function capContext<T extends { contextWindow?: number }>(model: T): T {
  if (model && (!model.contextWindow || model.contextWindow > CONTEXT_LIMIT)) model.contextWindow = CONTEXT_LIMIT;
  return model;
}
const capped = (m: any) => (m && (!m.contextWindow || m.contextWindow > CONTEXT_LIMIT) ? { ...m, contextWindow: CONTEXT_LIMIT } : m);

/** Wrap the catalog so every lookup is capped. Returns true when the wrap is in place. */
export function installContextCap(registry: any): boolean {
  const models = registry?.runtime?.models;
  if (!models || typeof models.getModels !== "function") return false;
  if (models[WRAPPED]) return true;
  for (const name of ["getModels", "getAllModels"] as const) {
    const orig = models[name];
    if (typeof orig === "function") models[name] = (...a: any[]) => orig.apply(models, a).map(capped);
  }
  models[WRAPPED] = true;
  return true;
}

/** Models still reporting more than the cap; empty when the cap works. */
export function overLimit(registry: any): string[] {
  const all: any[] = registry?.getAll?.() ?? [];
  return all.filter((m) => (m.contextWindow ?? 0) > CONTEXT_LIMIT).map((m) => `${m.provider}/${m.id} ${m.contextWindow}`);
}
