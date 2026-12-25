// brook 11-27: "model choices live in ONE place, by role, so a model upgrade is one line or nothing."
// brook 12-06 (PR 2): a role is {provider, family, version}; version "newest" picks the highest version of that family in
// Pi's catalog, or names one model id. The defaults are the plugins' config parts' `roles` (the only model names in selection
// code; tests/core/flow-models-one-place.test.mjs bans the rest); ~/.phi/config.json `models` overrides any role.
// Tiers like astra/pro are their own family, so family sol never lands on them.
import { configDefaults, configParts, readConfig } from "./config.ts";
import type { CatalogModel, ModelRef } from "./config-nodes.ts";
import { sameProvider } from "./provider-ids.ts";

/** The models the provider plugins serve (each config part's catalog). */
const defaultCatalog = (): CatalogModel[] => configParts.flatMap(p => p.catalog?.() ?? []);

/** "gpt-6.2-sol" -> sol [6,2]; "claude-opus-5-5" -> opus [5,5]; dated snapshots (…-20251001) -> undefined. */
export function familyVersion(id: string): { family: string; version: number[] } | undefined {
	const c = /^claude-([a-z]+)-(\d+(?:-\d+)*)$/.exec(id);
	if (c) { const v = c[2]!.split("-").map(Number); return v.some(n => n >= 100) ? undefined : { family: c[1]!, version: v }; }
	const g = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(id);
	const n = g ?? /^gemini-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(id);
	return n ? { family: n[2]!, version: n[1]!.split(".").map(Number) } : undefined;
}
const newer = (a: number[], b: number[]) => { for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0); return false; };

/** A ref -> "provider/id": version "newest" picks from `catalog` (that provider's models), else the id as given. */
export function resolveModel(ref: ModelRef, catalog: CatalogModel[] = defaultCatalog()): string | undefined {
	if (ref.version !== "newest") return `${ref.provider}/${ref.version}`;
	let best: { id: string; version: number[] } | undefined;
	for (const m of catalog) {
		const f = familyVersion(m.id);
		if (sameProvider(m.provider, ref.provider) && f?.family === ref.family && (!best || newer(f.version, best.version))) best = { id: m.id, version: f.version };
	}
	return best && `${ref.provider}/${best.id}`;
}

/** The model for a role (each config part names its own): config.json `models[role]`, else its default; resolved against `catalog`. */
export function modelFor(role: string, catalog: CatalogModel[] = defaultCatalog()): string {
	const ref = readConfig().models[role], fallback = configDefaults().models[role];
	if (!ref || !fallback) throw new Error(`no model role ${role} (no plugin names it)`);
	return resolveModel(ref, catalog) ?? resolveModel(fallback, catalog) ?? `${ref.provider}/${ref.family}`;
}
/** The id alone ("gpt-6.2-sol"), for callers that pick the provider themselves. */
export const modelIdFor = (role: string) => modelFor(role).split("/").slice(1).join("/");
