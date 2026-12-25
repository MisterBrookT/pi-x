// Pi's own model catalog. A provider plugin's config part lists the models it serves from here (model version "newest" picks
// among them). tools 2026-12-25: pi-x installed apart has its own, older pi-ai, and every role ran Opus 5.5 while the running Pi
// knew 5.6. So the catalog comes from the Pi that loads pi-x: the pi-ai next to its script. pi-x's own copy is only the fallback
// (tests, or a Pi whose script cannot be found).
import { readFileSync, realpathSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The pi-ai folders to try, the running Pi's first. */
export function catalogDirs(script = process.argv[1], own = import.meta.url): string[] {
	const dirs: string[] = [];
	// Pi is started through a link (/opt/homebrew/bin/pi): the lookup starts from the real script.
	const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
	for (const from of [script && pathToFileURL(real(script)).href, own]) {
		try { if (from) dirs.push(dirname(findPackageJSON("@earendil-works/pi-ai", from)!)); } catch { /* not found from there */ }
	}
	return [...new Set(dirs)];
}

/** Pi's own catalog file for a provider (pi-ai dist/providers/data/<name>.json), flattened to its chat models. */
export function piCatalog(name: "anthropic" | "openai-codex", dirs = catalogDirs()): any[] {
	for (const dir of dirs) {
		try {
			const groups = JSON.parse(readFileSync(join(dir, "dist", "providers", "data", `${name}.json`), "utf8"));
			return Object.values(groups).flatMap((g: any) => Object.entries(g).filter(([k]) => k.startsWith("chat:")).map(([, m]) => m));
		} catch { /* the next one */ }
	}
	return [];
}
