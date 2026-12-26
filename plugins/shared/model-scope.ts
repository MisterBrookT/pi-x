import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, resolveModelScopeWithDiagnostics, type ModelRuntime } from "@earendil-works/pi-coding-agent";

import { sameProvider } from "./provider-ids.ts";
import { resolveEntry } from "./role-models.ts";

type Ref = { provider: string; id: string };
const key = (m: Ref) => `${m.provider}/${m.id}`;
export type Scope = { patterns?: string[]; error?: string };

function cliScope(argv: readonly string[]): Scope | undefined {
	const flag = argv.findIndex(a => a === "--models" || a.startsWith("--models="));
	if (flag >= 0) {
		const raw = argv[flag] === "--models" ? argv[flag + 1] : argv[flag]?.slice("--models=".length);
		return { patterns: raw?.split(",").map(p => p.trim()).filter(Boolean) ?? [] };
	}
}

function readScope(file: string): Scope {
	try {
		const settings = JSON.parse(readFileSync(file, "utf8"));
		if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error("expected a settings object");
		if (!Object.hasOwn(settings, "enabledModels")) return {};
		const value: unknown = settings.enabledModels;
		if (!Array.isArray(value) || value.some(p => typeof p !== "string" || !p.trim())) throw new Error("enabledModels must be a list of nonempty patterns");
		return { patterns: value };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		return { patterns: [], error: `${file}: ${(error as Error).message}` };
	}
}

const fileCache = new Map<string, { stamp: string; scope: Scope }>();
export function modelScope(file = join(getAgentDir(), "settings.json"), argv = process.argv): Scope {
	const cli = cliScope(argv);
	if (cli) return cli;
	let stamp = "missing";
	try { const s = statSync(file); stamp = `${s.ino}:${s.mtimeMs}:${s.ctimeMs}:${s.size}`; } catch { /* readScope reports errors */ }
	const cached = fileCache.get(file);
	if (cached?.stamp === stamp) return cached.scope;
	const scope = readScope(file);
	fileCache.set(file, { stamp, scope });
	return scope;
}

/** `phi-anthropic/opus:medium` -> the newest Opus, by the rule models.yaml uses. Pi's own fuzzy match compares ids as text
 * (5-6 beats 5-10), so without this Auto could drop the model its role names. A provider's other name becomes the listed one. */
function familyPattern(written: string, available: readonly Ref[]): string {
	const name = written.slice(0, Math.max(0, written.indexOf("/"))), same = available.filter(m => sameProvider(m.provider, name));
	const pattern = !same.length || same.some(m => m.provider === name) ? written : same[0]!.provider + written.slice(name.length);
	const p = /^([^/:]+)\/([a-z]+)(:[a-z]+)?$/.exec(pattern);
	return p ? `${key(resolveEntry({ provider: p[1]!, id: p[2]! }, available))}${p[3] ?? ""}` : pattern;
}

export async function resolvePluginScope(scope: Scope, runtime: ModelRuntime) {
	if (scope.error || !scope.patterns?.length) return { scopedModels: [], diagnostics: [] };
	const available = await runtime.getAvailable();
	return resolveModelScopeWithDiagnostics(scope.patterns.map(p => familyPattern(p, available)), runtime);
}

type Registry<T extends Ref> = { getAvailable?(): T[]; getAll?(): T[] };
const resolutions = new WeakMap<ModelRuntime, { signature: string; result: ReturnType<typeof resolvePluginScope> }>();

/** Read-only eligibility. Never uses a resolved list belonging to different configured patterns. */
export async function pluginEligibility<T extends Ref>(registry: Registry<T>, native: readonly { model: Ref }[] = []) {
	const scope = modelScope();
	const available = registry.getAvailable?.() ?? registry.getAll?.() ?? [];
	if (scope.patterns === undefined) return { scope, models: available, diagnostics: [] };
	const { runtime } = registry as Registry<T> & { runtime?: ModelRuntime };
	if (!runtime) return { scope, models: filterModelScope(available, scope, native), diagnostics: [] };
	const signature = JSON.stringify([scope, available.map(key)]);
	let cached = resolutions.get(runtime);
	if (!cached || cached.signature !== signature) {
		cached = { signature, result: resolvePluginScope(scope, runtime) };
		resolutions.set(runtime, cached);
	}
	try {
		const result = await cached.result;
		return { scope, models: filterModelScope(available, scope, result.scopedModels), diagnostics: result.diagnostics };
	} catch (error) {
		if (resolutions.get(runtime) === cached) resolutions.delete(runtime);
		throw error;
	}
}

export function filterModelScope<T extends Ref>(models: readonly T[], scope: Scope, resolved: readonly { model: Ref }[] = []): T[] {
	if (scope.error || scope.patterns?.length === 0) return [];
	if (resolved.length) {
		const byKey = new Map(models.map(m => [key(m), m]));
		return resolved.flatMap(({ model }) => byKey.get(key(model)) ?? []);
	}
	// Pi has no resolved entries here. Never turn an explicit empty or unresolved scope into all models.
	return scope.patterns === undefined ? [...models] : [];
}
