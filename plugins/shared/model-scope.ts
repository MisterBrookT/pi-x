import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, resolveModelScopeWithDiagnostics, type ModelRuntime } from "@earendil-works/pi-coding-agent";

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

export function modelScope(file = join(getAgentDir(), "settings.json"), argv = process.argv): Scope {
	const cli = cliScope(argv);
	if (cli) return cli;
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

export async function resolvePluginScope(scope: Scope, runtime: ModelRuntime) {
	if (scope.error || !scope.patterns?.length) return { scopedModels: [], diagnostics: [] };
	return resolveModelScopeWithDiagnostics(scope.patterns, runtime);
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
