// Update check (tools 2026-12-26): a role that names a family (`phi-anthropic/opus`) means the newest model the running Pi lists.
// On 12-25 pi-x read another Pi's catalog and stayed on older models without a word. So a new version must resolve every family to
// Pi's own newest one, else it does not go live. Pi's newest is worked out here, apart from pi-x's resolver.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { PROVIDERS, sameProvider } from "../plugins/shared/provider-ids.ts";

/** Pi's provider -> the one of ours that serves the same models. */
const PAIRS = { anthropic: PROVIDERS.anthropic.current, "openai-codex": PROVIDERS.codex.current };
const FORMS = { anthropic: /^claude-(?<family>[a-z]+)-(?<version>\d{1,2}(?:-\d{1,2})*)$/, "openai-codex": /^gpt-(?<version>\d+(?:\.\d+)*)-(?<family>[a-z]+)$/ };
const order = (a, b) => a.localeCompare(b, "en", { numeric: true });

/** `all`: Pi's whole model list, [{provider, id}]. -> [{role entry, id: what it must resolve to}]. */
export function expected(all) {
	return Object.entries(PAIRS).flatMap(([pi, ours]) => {
		const best = {};
		for (const { id } of all.filter(m => m.provider === pi)) {
			const g = FORMS[pi].exec(id)?.groups;
			if (g && (!best[g.family] || order(g.version, best[g.family].version) > 0)) best[g.family] = { id, version: g.version };
		}
		return Object.entries(best).map(([family, b]) => ({ provider: ours, family, id: b.id }));
	});
}

/** What is wrong, one text per family; a Pi that lists none of its own models is wrong too. pi-x resolves a family in two places:
 *  `resolve` (resolveEntry: models.yaml's roles, from the registered models) and `named` (resolveModel: web search, 4u, from the catalog). */
export function outdated(all, resolve, named) {
	const want = expected(all), ours = all.filter(m => Object.values(PAIRS).some(p => sameProvider(p, m.provider)));
	const none = Object.keys(PAIRS).filter(pi => !want.some(w => w.provider === PAIRS[pi])).map(pi => `Pi lists no ${pi} model`);
	const wrong = (w, got) => got === w.id ? [] : [`${w.provider}/${w.family} is ${got && got !== w.family ? got : "no model"}, Pi has ${w.id}`];
	return [...new Set([...none, ...want.flatMap(w => [...wrong(w, resolve({ provider: w.provider, id: w.family }, ours).id),
		...wrong(w, named({ provider: w.provider, family: w.family, version: "newest" })?.split("/")[1])])])];
}

/** A Pi extension, written to `home`, that puts outdated() for the version in `dir` and the providers Pi then has into `out` and ends Pi. */
export function writeProbe(home, dir, out) {
	const file = join(home, "newest-models-probe.mjs"), url = p => JSON.stringify(pathToFileURL(p).href);
	writeFileSync(file, `import { writeFileSync } from "node:fs";
import { outdated } from ${url(import.meta.filename)};
export default pi => { pi.on("session_start", async (_e, ctx) => {
	let r; try { const { resolveEntry } = await import(${url(join(dir, "plugins/shared/role-models.ts"))}), { resolveModel } = await import(${url(join(dir, "plugins/shared/models.ts"))}); r = outdated(ctx.modelRegistry.getAll(), resolveEntry, resolveModel); } catch (e) { r = [String(e.message ?? e)]; }
	writeFileSync(${JSON.stringify(out)}, JSON.stringify({ old: r, providers: [...new Set(ctx.modelRegistry.getAll().map(m => m.provider))] })); process.exit(0);
}); };
`);
	return file;
}
