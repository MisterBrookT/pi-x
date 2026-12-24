// brook 12-19 (/model roles tab, page part): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// The Phi hub's API for the roles page: GET /api/model-roles, POST {role, list} (null = auto). Phi only: the hub finds this
// file (core/installed.ts); plain Pi never imports it. The logic is in seen.ts.
import type { HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { phiHome } from "../shared/phi-home.ts";
import { bindRoleHome, clearRole, readRoleModels, setRole } from "../shared/role-models.ts";
import { modelRolesBody, seenModels, validList } from "./seen.ts";

export { modelRolesBody, validList, seenFile, seenModels } from "./seen.ts";
// The hub is a separate process; no Pi extension binds its home.
bindRoleHome(phiHome);
const PATH = "/api/model-roles";
export const relay: RelayRule = (path, method) => (path === PATH || path.startsWith(`${PATH}/`)) && (method === "GET" || method === "POST");

export const modelRolesHub = (): HubPlugin => ctx => ({
	route(method, path, body) {
		if (path !== PATH && !path.startsWith(`${PATH}/`)) return undefined;
		const sid = path === PATH ? undefined : path.slice(PATH.length + 1);
		if (sid !== undefined && (!/^[\w-]{1,80}$/.test(sid) || !ctx.liveSessions().some(s => s.id === sid))) return { status: 404, body: { error: "Model scope session is not live" } };
		if (method === "GET") return modelRolesBody(sid).then(b => ({ status: 200, body: b }));
		if (method !== "POST") return undefined;
		return (async () => {
			const input = await body().catch(() => undefined);
			const role = input?.role;
			if (typeof role !== "string" || !/^[\w-]{1,40}$/.test(role)) return { status: 400, body: { error: "role must be a role name" } };
			const list = validList(input?.list);
			if (typeof list === "string") return { status: 400, body: { error: list } };
			try {
				const existing = readRoleModels().table[role] ?? [];
				const models = sid ? await seenModels(sid) : [];
				const same = (a: { provider: string; id: string }, b: { provider: string; id: string }) => a.provider === b.provider && a.id === b.id;
				const invalid = list?.find(m => !existing.some(e => same(e, m)) && !models.some(e => e.eligible === true && same(e, m)));
				if (invalid) return { status: 400, body: { error: `${invalid.provider}/${invalid.id} is outside the available Pi model scope` } };
				if (list) setRole(role, list); else clearRole(role); }
			catch (e) { return { status: 400, body: { error: `Not saved: ${(e as Error).message}` } }; }
			return { status: 200, body: await modelRolesBody(sid) };
		})();
	},
});
export const hub = modelRolesHub();
