// brook 12-18: "choose the model by role from one config table he edits", after oh-my-pi's `modelRoles`: role -> ordered
// list, the first signed-in model wins. The table is <phi home>/models.yaml; missing = written with the defaults below.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type * as Yaml from "yaml";
import { familyVersion, resolveModel } from "./models.ts";
import { currentKey, sameProvider } from "./provider-ids.ts";

// Where models.yaml and its stamps live: PHI_HOME when set, else the Phi host's home (hostServices(pi).phiHome, bound by the
// plugin entry through bindRoleHome so a Phi session with PHI_HOME unset keeps ~/.phi/models.yaml), else Pi's agent dir
// (standalone Pi never writes into ~/.phi). On globalThis: each extension load gets its own module copy.
type HomeFn = () => string | undefined;
const HOME_KEY = Symbol.for("pi-extensions.role-models-home");
const bound = () => (globalThis as { [HOME_KEY]?: HomeFn })[HOME_KEY];
/** The plugin entry passes the host's home (a function, read at each use); undefined clears it. */
export const bindRoleHome = (home: HomeFn | undefined): void => { (globalThis as { [HOME_KEY]?: HomeFn })[HOME_KEY] = home; };
// Pi's agent dir is PI_CODING_AGENT_DIR, else ~/.pi/agent (what getAgentDir() returns); not imported, so startup loads no Pi SDK here.
const agentDir = (): string => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const roleHome = (): string => process.env.PHI_HOME ?? bound()?.() ?? agentDir();

export const DEFAULT_MODELS_YAML = `# Ordered models by role. Each entry is provider/id, optionally followed by :effort.
# provider/family (phi-anthropic/opus) is the newest version of that family; provider/id pins one version.
# Models must be available and in Pi's enabledModels scope when that scope is configured.
{}
`;

export const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"] as const;
export interface RoleModel { provider: string; id: string; thinking?: typeof THINKING[number] }
export type RoleTable = Record<string, RoleModel[]>;

export const roleModelsFile = (): string => join(roleHome(), "models.yaml");
const modelsFile = roleModelsFile;

/** Edit the target of an existing link, not the link itself. Never seed a missing link target. */
function modelTarget(path: string): string {
	if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return path;
	try {
		const target = realpathSync(path);
		if (!statSync(target).isFile()) throw new Error("not a regular file");
		return target;
	} catch (e) { throw new Error(`${path}: cannot use linked model file: ${(e as Error).message}`); }
}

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

// brook 12-19 (Pi startup 6.6 s, target < 1.5 s): `yaml` is 74 files, the largest personal import at load. Startup reads
// models.yaml with the small reader below; `yaml` is loaded (sync require: its node build is CommonJS) only by the writer
// and for a file the reader does not take.
let yamlLib: typeof Yaml | undefined;
const yaml = (): typeof Yaml => (yamlLib ??= createRequire(import.meta.url)("yaml") as typeof Yaml);

const KEY = /^([A-Za-z_][\w-]*):[ \t]*(?:#.*)?$/, ITEM = /^( *)- +([A-Za-z0-9_][\w.\/:@+-]*?)[ \t]*(?:[ \t]#.*)?$/;
/** The plain form only: `role:` lines, each with `- provider/id[:thinking]` items, comments and blank lines. Returns what
 * yaml.parse would, or undefined for anything else (flow lists, quotes, anchors, a role with no items, ...): yaml reads it. */
export function readSimpleYaml(text: string): Record<string, string[]> | undefined {
	return /^(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*[ \t]*\{\}[ \t]*(?:#[^\r\n]*)?\s*$/.test(text) ? {} : readBlockRoles(text);
}

function readBlockRoles(text: string): Record<string, string[]> | undefined {
	const out: Record<string, string[]> = {};
	let list: string[] | undefined, indent: number | undefined;
	for (const line of text.split(/\r?\n/)) {
		if (/^ *(#.*)?$/.test(line)) continue;
		const k = KEY.exec(line), it = ITEM.exec(line);
		if (k && !BAD_KEY.test(k[1]!) && !Object.hasOwn(out, k[1]!) && list?.length !== 0) { out[k[1]!] = list = []; indent = undefined; continue; }
		if (!it || !list || !isEntry(it[2]!) || (indent ?? it[1]!.length) !== it[1]!.length) return undefined;
		indent = it[1]!.length; list.push(it[2]!);
	}
	return list?.length ? out : undefined;
}
const BAD_KEY = /^(true|false|null|yes|no|on|off|y|n|__proto__)$/i;
const isEntry = (v: string) => v.includes("/") && !v.endsWith(":");

/** Parse the YAML text; throws naming the problem. */
function parseRoleModels(text: string): RoleTable {
	const doc = (readSimpleYaml(text) ?? yaml().parse(text)) as unknown;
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
		if (!existsSync(path)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(modelTarget(path), DEFAULT_MODELS_YAML, { flag: "wx" }); }
		const mtime = statSync(path).mtimeMs;
		if (cache?.path === path && cache.mtime === mtime) return cache;
		let table = cache?.path === path ? cache.table : {}, error: string | undefined;
		try { table = parseRoleModels(readFileSync(path, "utf8")); }
		catch (e) { error = `${path}: ${(e as Error).message}; keeping the last valid roles`; }
		cache = { path, mtime, table, error };
		return cache;
	} catch (e) { return { table: cache?.path === path ? cache.table : {}, error: `${path}: ${(e as Error).message}; keeping the last valid roles` }; }
}

/** The roles every table shows, in this order; other keys in the file follow. */
export const STANDARD_ROLES = ["desk", "meta", "plain", "worker", "scout"] as const;
/** The built-in list of a role (what a role with no key in the file falls back to). */
export const defaultList = (role: string): RoleModel[] | undefined => DEFAULTS[role];
/** A role's list: its key in the file, else the built-in default list. */
export const roleList = (role: string): RoleModel[] | undefined => readRoleModels().table[role];

// brook 12-20 "one model rule everywhere": every role is an ordered list; a session uses the first model that is signed in
// and not out of quota. Whether a model is out is the account layer's answer (route-decide.ts decide(), the one rule Auto
// uses too); the account plugin installs it here, so this file needs no account code. Without it every model counts as usable.
type Usable = (m: { provider: string; id: string }) => boolean;
const usableHook = () => (globalThis as { __phiModelUsable?: Usable });
export const setModelUsable = (f: Usable | undefined) => { usableHook().__phiModelUsable = f; };
const usable = (m: { provider: string; id: string }) => { try { return usableHook().__phiModelUsable?.(m) ?? true; } catch { return true; } };

type Named = { provider: string; id: string };
/** brook 12-24: an entry may name a family (`phi-anthropic/opus`): the newest version of it in `models`. An exact id, or a
 * family with no version there, comes back as written. The table and the file keep the family form. */
export function resolveEntry<T extends Named>(m: T, models: readonly Named[]): T {
	if (!/^[a-z]+$/.test(m.id) || models.some(x => sameProvider(x.provider, m.provider) && x.id === m.id)) return m;
	const hit = resolveModel({ provider: m.provider, family: m.id, version: "newest" }, models as Named[]);
	return hit ? { ...m, id: hit.slice(m.provider.length + 1) } : m;
}
/** The entry under the provider name `models` lists it by: the other name of a provider resolves but is not listed. */
export function listed<T extends Named>(m: T, models: readonly Named[]): T {
	const same = models.filter(x => sameProvider(x.provider, m.provider) && x.id === m.id);
	return !same.length || same.some(x => x.provider === m.provider) ? m : { ...m, provider: same[0]!.provider };
}
/** The entry of `list` a model came from: its exact id, else its family. */
export function entryFor<T extends Named>(list: readonly T[] | undefined, model: Named): T | undefined {
	const mine = list?.filter(x => sameProvider(x.provider, model.provider));
	return mine?.find(x => x.id === model.id) ?? mine?.find(x => x.id === familyVersion(model.id)?.family);
}

/** The role's first entry present in `available` and not out of quota; when every signed-in entry is out, the first
 * signed-in one (its own error then says why). undefined = no list or none signed in. */
export function pickForRole(role: string, available: { provider: string; id: string }[]): RoleModel | undefined {
	const signed = (roleList(role) ?? []).map(m => listed(resolveEntry(m, available), available)).filter(m => available.some(a => sameProvider(a.provider, m.provider) && a.id === m.id));
	return signed.find(usable) ?? signed[0];
}

// ---- The one writer (brook 12-19, /model roles tab). Keeps the file's comments (yaml Document API), validates the result
// before writing, writes atomically (tmp + rename) and stamps models-apply.json {roles: {role: at}} so live sessions of that role
// switch in place (plugins/model-roles/apply.ts).
export const formatEntry = (m: RoleModel): string => `${m.provider}/${m.id}${m.thinking ? `:${m.thinking}` : ""}`;
const applyFile = () => join(roleHome(), "models-apply.json");
export interface ApplyStamp { role: string; at: number }
/** brook 12-19: one save time per role, so saving desk then meta leaves both pending (one {role, at} lost the first). */
type ApplyFile = { roles: Record<string, number> };
function readApplyFile(): ApplyFile {
	try {
		const s = JSON.parse(readFileSync(applyFile(), "utf8")) as { roles?: Record<string, unknown>; role?: unknown; at?: unknown };
		const roles: Record<string, number> = {};
		for (const [k, v] of Object.entries(s.roles ?? {})) if (typeof v === "number") roles[k] = v;
		if (typeof s.role === "string" && typeof s.at === "number") roles[s.role] = Math.max(roles[s.role] ?? 0, s.at); // the older one-role file
		return { roles };
	} catch { return { roles: {} }; }
}

function writeAtomic(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
	const mode = statSync(path, { throwIfNoEntry: false })?.mode;
	writeFileSync(tmp, text, { mode, flag: "wx" });
	try { renameSync(tmp, path); }
	catch (error) { unlinkSync(tmp); throw error; }
}

/** The last save's stamp for `role`, or (no role) the newest save of any role; undefined when none. */
export function readApplyStamp(role?: string): ApplyStamp | undefined {
	const entries = Object.entries(readApplyFile().roles).filter(([r]) => role === undefined || r === role);
	const [r, at] = entries.sort((a, b) => b[1] - a[1])[0] ?? [];
	return r === undefined || at === undefined ? undefined : { role: r, at };
}

let lastAt = 0;
/** Change the file with `edit` on its YAML document; throws (file untouched) if the result is not a valid table. */
function writeRoleModels(role: string, edit: (doc: Yaml.Document.Parsed, y: typeof Yaml) => void): RoleTable {
	const path = modelTarget(modelsFile());
	const text = existsSync(path) ? readFileSync(path, "utf8") : DEFAULT_MODELS_YAML;
	const y = yaml(), doc = y.parseDocument(text);
	if (doc.errors.length) throw new Error(`${path}: ${doc.errors[0]!.message}; fix it by hand first`);
	if (y.isMap(doc.contents)) doc.contents.flow = false;
	edit(doc, y);
	const out = doc.toString();
	const table = parseRoleModels(out);
	writeAtomic(path, out);
	cache = undefined;
	const at = Math.max(Date.now(), lastAt + 1);
	lastAt = at;
	const stamps = readApplyFile();
	stamps.roles[role] = at;
	writeAtomic(applyFile(), `${JSON.stringify(stamps)}\n`);
	return table;
}

/** Set a role's ordered list (an empty list clears it); a model twice is refused. Items already in the file keep their comments. */
export function setRole(role: string, list: RoleModel[]): RoleTable {
	if (!/^[\w-]+$/.test(role)) throw new Error(`"${role}" is not a role name`);
	if (!list.length) return clearRole(role);
	const values = list.map(m => formatEntry(entry(role, formatEntry(m))));
	// brook 12-19: one row per model in a role; effort is set on that row.
	const seen = new Set<string>();
	for (const m of list) {
		const key = currentKey(`${m.provider}/${m.id}`);
		if (seen.has(key)) throw new Error(`${key} is already in ${role}; change its effort instead`);
		seen.add(key);
	}
	return writeRoleModels(role, (doc, y) => {
		const seq = doc.get(role, true);
		if (!y.isSeq(seq)) { doc.set(role, doc.createNode(values)); return; }
		values.forEach((v, i) => {
			const item = seq.items[i];
			if (item instanceof y.Scalar) item.value = v;
			else seq.items[i] = doc.createNode(v);
		});
		seq.items.length = values.length;
	});
}

/** Delete a role's key: it falls back to the built-in default list. */
export function clearRole(role: string): RoleTable {
	return writeRoleModels(role, doc => { doc.delete(role); });
}

// While a role's model is being set (role taken, or a save applied), a model_select is the role's, not the session's own
// pick; plugins/model-roles reads this to tell a session override from a role apply.
const applying = () => ((globalThis as { __phiRoleApply?: { n: number } }).__phiRoleApply ??= { n: 0 });
export async function withRoleApply<T>(fn: () => Promise<T>): Promise<T> {
	applying().n++;
	try { return await fn(); } finally { applying().n--; }
}
export const isRoleApply = (): boolean => applying().n > 0;

/** brook 12-21: `pi --model X` at launch pins X like /model: no role model is taken over it. Read from Pi's own argv. */
export const launchModelPinned = (argv: readonly string[] = process.argv): boolean => argv.some(a => a === "--model" || a.startsWith("--model="));
