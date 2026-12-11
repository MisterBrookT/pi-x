// Pi's own model catalog, read from the installed pi-ai package. A provider plugin's config part lists the models it
// serves from here (model version "newest" picks among them).
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";

/** Pi's own catalog file for a provider (pi-ai dist/providers/data/<name>.json), flattened to its chat models. */
export function piCatalog(name: "anthropic" | "openai-codex"): any[] {
	try {
		const dir = dirname(findPackageJSON("@earendil-works/pi-ai", import.meta.url)!);
		const groups = JSON.parse(readFileSync(join(dir, "dist", "providers", "data", `${name}.json`), "utf8"));
		return Object.values(groups).flatMap((g: any) => Object.entries(g).filter(([k]) => k.startsWith("chat:")).map(([, m]) => m));
	} catch { return []; }
}
