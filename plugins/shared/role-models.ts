// brook 12-18: "choose the model by role from one config table he edits", after oh-my-pi's `modelRoles`: role -> ordered
// list, the first signed-in model wins. The table is <phi home>/models.yaml; missing = written with the defaults below.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { phiHome } from "../core/phi-home.ts";

export const DEFAULT_MODELS_YAML = `# Model per role (after oh-my-pi's modelRoles). Each role: an ordered list; the first signed-in model wins.
# Entry: provider/model-id, optional :thinking (off|minimal|low|medium|high|xhigh). /model in a session still overrides.
# desk and meta talk with brook: Opus 5.5 is the friendliest to talk with, not simply the strongest model.
desk:
  - phi-anthropic/claude-opus-5-5:medium
meta:
  - phi-anthropic/claude-opus-5-5:medium
plain:
  - phi-anthropic/claude-opus-5-5
worker:
  - phi-anthropic/claude-opus-5-5:low
  - phi-codex/gpt-6.3-astra:low
  - antigravity-acp/gemini-4-neon:low
scout:
  - phi-anthropic/claude-sonnet-5-5:low
  - antigravity-acp/gemini-4-neon:low
`;

const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export interface RoleModel { provider: string; id: string; thinking?: typeof THINKING[number] }
export type RoleTable = Record<string, RoleModel[]>;

const modelsFile = () => join(phiHome(), "models.yaml");

/** One entry `provider/id[:thinking]`; throws naming the problem. */
function entry(role: string, raw: unknown): RoleModel {
	if (typeof raw !== "string") throw new Error(`${role}: entry ${JSON.stringify(raw)} is not a string`);
	let s = raw.trim(), thinking: string | undefined;
	const colon = s.lastIndexOf(":");
	if (colon > s.indexOf("/")) { thinking = s.slice(colon + 1); s = s.slice(0, colon); }
	const slash = s.indexOf("/");
	if (slash <= 0 || slash === s.length - 1) throw new Error(`${role}: "${raw}" is not provider/model-id`);
	if (thinking !== undefined && !(THINKING as readonly string[]).includes(thinking)) throw new Error(`${role}: "${raw}" thinking must be one of ${THINKING.join("|")}`);
	return { provider: s.slice(0, slash), id: s.slice(slash + 1), ...(thinking ? { thinking: thinking as RoleModel["thinking"] } : {}) };
}

/** Parse the YAML text; throws naming the problem. */
function parseRoleModels(text: string): RoleTable {
	const doc = parse(text) as unknown;
	if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("the top level must be role: [models]");
	const out: RoleTable = {};
	for (const [role, list] of Object.entries(doc)) {
		if (!Array.isArray(list)) throw new Error(`${role}: must be a list of provider/model-id`);
		out[role] = list.map(e => entry(role, e));
	}
	return out;
}

const DEFAULTS = parseRoleModels(DEFAULT_MODELS_YAML);
let cache: { path: string; mtime: number; table: RoleTable; error?: string } | undefined;

/** The table and, for a bad file, an error to show (the defaults are used then). A missing file is written once. */
export function readRoleModels(): { table: RoleTable; error?: string } {
	const path = modelsFile();
	try {
		if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, DEFAULT_MODELS_YAML); }
		const mtime = statSync(path).mtimeMs;
		if (cache?.path === path && cache.mtime === mtime) return cache;
		let table = DEFAULTS, error: string | undefined;
		try { table = parseRoleModels(readFileSync(path, "utf8")); }
		catch (e) { error = `${path}: ${(e as Error).message}; using the default models`; }
		cache = { path, mtime, table, error };
		return cache;
	} catch (e) { return { table: DEFAULTS, error: `${path}: ${(e as Error).message}; using the default models` }; }
}

/** @public the table (role -> ordered list). */
export const roleModels = (): RoleTable => readRoleModels().table;

/** The role's first entry present in `available`; undefined = no list or none signed in. */
export function pickForRole(role: string, available: { provider: string; id: string }[]): RoleModel | undefined {
	return roleModels()[role]?.find(m => available.some(a => a.provider === m.provider && a.id === m.id));
}
