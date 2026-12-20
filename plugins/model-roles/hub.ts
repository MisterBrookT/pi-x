// brook 12-19 (/model roles tab, page part): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// GET /api/model-roles -> {roles, models, defaults}; POST /api/model-roles {role, list} (null = auto) writes through the
// one writer (shared/role-models.ts setRole/clearRole, which stamps models-apply.json like the TUI's Ctrl+S).
// Signed-in state: what Pi itself sees. Each Pi session writes its registry (Pi's built-ins plus the extension providers,
// phi-anthropic, phi-codex, antigravity-acp...) to <phi home>/models-seen.json (index.ts); the hub reads that. Before any
// session has written it, the hub asks Pi's ModelRuntime over ~/.pi/agent auth.json + models.json (built-ins only).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { phiHome } from "../core/phi-home.ts";
import { clearRole, defaultList, readRoleModels, setRole, THINKING, type RoleModel } from "../shared/role-models.ts";
import { rolesOf, type ModelInfo } from "./state.ts";

export interface PageModel { provider: string; id: string; name?: string; signedIn: boolean }
export const seenFile = () => join(phiHome(), "models-seen.json");

/** The models Pi sees and whether each is signed in. */
export async function seenModels(): Promise<PageModel[]> {
	try {
		const s = JSON.parse(readFileSync(seenFile(), "utf8")) as { models?: ModelInfo[] };
		if (Array.isArray(s.models) && s.models.length) return s.models.map(m => ({ provider: m.provider, id: m.id, name: m.name, signedIn: !!m.signed }));
	} catch { /* no session wrote it yet */ }
	const { ModelRuntime, getAgentDir } = await import("@earendil-works/pi-coding-agent");
	const dir = getAgentDir();
	const rt = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: join(dir, "models.json") });
	const signed = new Set(rt.getAvailableSnapshot().map(m => `${m.provider}/${m.id}`));
	return rt.getModels().map(m => ({ provider: m.provider, id: m.id, name: m.name, signedIn: signed.has(`${m.provider}/${m.id}`) }));
}

/** The GET body: each role's list (its key, else the default list) with signed-in per entry. `auto` is metadata naming roles that use defaults. */
export async function modelRolesBody() {
	const { table, error } = readRoleModels(), models = await seenModels();
	const on = (m: RoleModel) => models.some(x => x.provider === m.provider && x.id === m.id && x.signedIn);
	const roles: Record<string, (RoleModel & { signedIn: boolean })[]> = {}, defaults: Record<string, RoleModel[]> = {}, auto: string[] = [];
	for (const role of rolesOf(table)) {
		const d = defaultList(role);
		if (d) defaults[role] = d;
		if (!table[role]) auto.push(role);
		roles[role] = (table[role] ?? d ?? []).map(m => ({ ...m, signedIn: on(m) }));
	}
	return { roles, auto, defaults, models, thinking: THINKING, ...(error ? { error } : {}) };
}

/** A POST body's list: null (auto) or provider/id/thinking entries; a string names the problem. */
export function validList(list: unknown): RoleModel[] | null | string {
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

const PATH = "/api/model-roles";
export const relay: RelayRule = (path, method) => path === PATH && (method === "GET" || method === "POST");

export const modelRolesHub = (): HubPlugin => () => ({
	route(method, path, body) {
		if (path !== PATH) return undefined;
		if (method === "GET") return modelRolesBody().then(b => ({ status: 200, body: b }));
		if (method !== "POST") return undefined;
		return (async () => {
			const input = await body().catch(() => undefined);
			const role = input?.role;
			if (typeof role !== "string" || !/^[\w-]{1,40}$/.test(role)) return { status: 400, body: { error: "role must be a role name" } };
			const list = validList(input?.list);
			if (typeof list === "string") return { status: 400, body: { error: list } };
			try { if (list) setRole(role, list); else clearRole(role); }
			catch (e) { return { status: 400, body: { error: `Not saved: ${(e as Error).message}` } }; }
			return { status: 200, body: await modelRolesBody() };
		})();
	},
});
export const hub = modelRolesHub();
