// brook 12-19 (/model roles tab, page part): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// phi draws the page and runs scripts/model-roles.mjs, which prints and saves through this file. A save goes through the
// one writer (shared/role-models.ts setRole/clearRole, which stamps models-apply.json like the TUI's Ctrl+S).
// Signed-in state: what Pi itself sees. Each Pi session writes its registry (Pi's built-ins plus the extension providers,
// phi-anthropic, phi-codex, antigravity-acp...) to <phi home>/models-seen.json (index.ts); this reads that. Before any
// session has written it, it asks Pi's ModelRuntime over ~/.pi/agent auth.json + models.json (built-ins only).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { clearRole, defaultList, readRoleModels, roleModelsFile, setRole, THINKING, type RoleModel } from "../shared/role-models.ts";
import { sameProvider } from "../shared/provider-ids.ts";
import { rolesOf, shownEntry, type ModelInfo } from "./state.ts";
import { modelScope } from "../shared/model-scope.ts";

export interface PageModel { provider: string; id: string; name?: string; signedIn: boolean; eligible?: boolean }
export const seenFile = (sid?: string) => join(dirname(roleModelsFile()), sid ? `models-seen-${sid}.json` : "models-seen.json");

/** The models Pi sees and whether each is signed in. */
async function seenModels(sid?: string): Promise<PageModel[]> {
	try {
		const s = JSON.parse(readFileSync(seenFile(sid), "utf8")) as { models?: ModelInfo[]; scope?: string };
		const currentScope = JSON.stringify(modelScope(undefined, []));
		if (Array.isArray(s.models) && s.models.length) return s.models.map(m => ({ provider: m.provider, id: m.id, name: m.name, signedIn: !!m.signed, eligible: !!sid && s.scope === currentScope && m.eligible }));
	} catch { /* no session wrote it yet */ }
	const { ModelRuntime, getAgentDir } = await import("@earendil-works/pi-coding-agent");
	const dir = getAgentDir();
	const rt = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
	const signed = new Set(rt.getAvailableSnapshot().map(m => `${m.provider}/${m.id}`));
	return rt.getModels().map(m => ({ provider: m.provider, id: m.id, name: m.name, signedIn: signed.has(`${m.provider}/${m.id}`) }));
}

/** What `read` prints: each role's list (its key, else the default list) with signed-in per entry. `auto` is metadata naming roles that use defaults. */
export async function modelRolesBody(sid?: string) {
	const { table, error } = readRoleModels(), models = await seenModels(sid);
	const infos = models.map(m => ({ provider: m.provider, id: m.id, signed: m.signedIn, eligible: m.eligible }));
	const families: Record<string, string> = {}; // "phi-anthropic/opus" -> the id it means now
	const on = (m: RoleModel) => {
		const now = shownEntry(m, infos);
		if (now.id !== m.id) families[`${m.provider}/${m.id}`] = now.id;
		return infos.some(x => sameProvider(x.provider, now.provider) && x.id === now.id && x.signed);
	};
	const roles: Record<string, (RoleModel & { signedIn: boolean })[]> = {}, defaults: Record<string, RoleModel[]> = {}, auto: string[] = [];
	for (const role of rolesOf(table)) {
		const d = defaultList(role);
		if (d) defaults[role] = d;
		if (!table[role]) auto.push(role);
		roles[role] = (table[role] ?? d ?? []).map(m => ({ ...m, signedIn: on(m) }));
	}
	return { roles, auto, defaults, families, models, thinking: THINKING, ...(error ? { error } : {}) };
}

/** A list to save: null (auto) or provider/id/thinking entries; a string names the problem. */
function validList(list: unknown): RoleModel[] | null | string {
	if (list === null) return null;
	if (!Array.isArray(list) || list.length > 20) return "list must be an array of up to 20 models, or null for auto";
	const out: RoleModel[] = [];
	for (const e of list as Record<string, unknown>[]) {
		const m = validEntry(e);
		if (typeof m === "string") return m;
		out.push(m);
	}
	return out.length ? out : null;
}
function validEntry(e: Record<string, unknown> | null): RoleModel | string {
	const ok = (v: unknown, bad: RegExp): v is string => typeof v === "string" && !!v && !bad.test(v);
	if (!e || !ok(e.provider, /[\s:/]/) || !ok(e.id, /\s/)) return "each entry needs provider and id";
	if (e.thinking !== undefined && !(THINKING as readonly string[]).includes(e.thinking as string)) return `thinking must be one of ${THINKING.join("|")}`;
	return { provider: e.provider, id: e.id, ...(e.thinking ? { thinking: e.thinking as RoleModel["thinking"] } : {}) };
}

/** Save {role, list} (list null = auto), for scripts/model-roles.mjs. -> the new state, or only {error}. */
export async function saveRole(input: { role?: unknown; list?: unknown } | undefined, sid?: string): Promise<Awaited<ReturnType<typeof modelRolesBody>> | { error: string }> {
	const role = input?.role;
	if (typeof role !== "string" || !/^[\w-]{1,40}$/.test(role)) return { error: "role must be a role name" };
	const list = validList(input?.list);
	if (typeof list === "string") return { error: list };
	try {
		const existing = readRoleModels().table[role] ?? [], models = sid ? await seenModels(sid) : [];
		const same = (a: { provider: string; id: string }, b: { provider: string; id: string }) => sameProvider(a.provider, b.provider) && a.id === b.id;
		const invalid = list?.find(m => !existing.some(e => same(e, m)) && !models.some(e => e.eligible === true && same(e, m)));
		if (invalid) return { error: `${invalid.provider}/${invalid.id} is outside the available Pi model scope` };
		if (list) setRole(role, list); else clearRole(role);
	} catch (e) { return { error: `Not saved: ${(e as Error).message}` }; }
	return modelRolesBody(sid);
}
