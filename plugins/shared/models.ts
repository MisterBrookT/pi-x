// brook 11-27: "model choices live in ONE place, by role, so a model upgrade is one line or nothing."
// brook 12-06 (PR 2): a role is {provider, family, version}; version "newest" picks the highest version of that family in
// Pi's catalog, or names one model id. The defaults are the installed config parts' `roles` (the only model names in selection
// code; tests/core/flow-models-one-place.test.mjs bans the rest); ~/.phi/config.json `models` overrides any role.
// Tiers like astra/pro are their own family, so family sol never lands on them.
import { configDefaults, readConfig } from "../core/config.ts";
import type { CatalogModel, ModelRef } from "../core/config-nodes.ts";
import { installedConfig } from "../core/installed-config.ts";

/** A model role; each installed config part names its own (plugins/core/installed-config.ts). */
export type Role = string;
export type { CatalogModel, ModelRef };
/** The default per role, from the installed config parts. */
export const MODEL_DEFAULTS: Record<Role, ModelRef> = configDefaults().models;

/** The models the installed provider plugins serve (each config part's catalog). */
export const defaultCatalog = (): CatalogModel[] => installedConfig.flatMap(p => p.catalog?.() ?? []);

/** "gpt-6.2-sol" -> sol [6,2]; "claude-opus-5-5" -> opus [5,5]; dated snapshots (…-20251001) -> undefined. */
export function familyVersion(id: string): { family: string; version: number[] } | undefined {
	const c = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
	if (c) { const v = c[2]!.split("-").map(Number); return v.some(n => n >= 100) ? undefined : { family: c[1]!, version: v }; }
	const g = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(id);
	return g ? { family: g[2]!, version: g[1]!.split(".").map(Number) } : undefined;
}
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); return false; };

/** A ref -> "provider/id": version "newest" picks from `catalog` (that provider's models), else the id as given. */
export function resolveModel(ref: ModelRef, catalog: CatalogModel[] = defaultCatalog()): string | undefined {
	if (ref.version !== "newest") return `${ref.provider}/${ref.version}`;
	let best: { id: string; version: number[] } | undefined;
	for (const m of catalog) {
		const f = familyVersion(m.id);
		if (m.provider === ref.provider && f?.family === ref.family && (!best || newer(f.version, best.version))) best = { id: m.id, version: f.version };
	}
	return best && `${ref.provider}/${best.id}`;
}

/** The model for a role: config.json `models[role]` (merged over the defaults); resolved against `catalog`. */
export function modelFor(role: Role, catalog?: CatalogModel[], models: Record<Role, ModelRef> = readConfig().models): string {
	const ref = models[role] ?? MODEL_DEFAULTS[role];
	if (!ref) throw new Error(`no model role ${role} (no installed plugin names it)`);
	return resolveModel(ref, catalog) ?? resolveModel(MODEL_DEFAULTS[role], catalog) ?? `${ref.provider}/${ref.family}`;
}
/** The id alone ("gpt-6.2-sol"), for callers that pick the provider themselves. */
export const modelIdFor = (role: Role, catalog?: CatalogModel[]) => modelFor(role, catalog).split("/").slice(1).join("/");
