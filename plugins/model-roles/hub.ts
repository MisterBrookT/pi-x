// brook 12-19 (/model roles tab, page part): "Page model picker (Ctrl+L, Mac and phone): same three tabs, same file."
// The Phi hub's API for the roles page: GET /api/model-roles, POST {role, list} (null = auto). Phi only: the hub finds this
// file (core/installed.ts); plain Pi never imports it. The logic is in seen.ts.
import type { HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { phiHome } from "../shared/phi-home.ts";
import { bindRoleHome } from "../shared/role-models.ts";
import { modelRolesBody, saveRole } from "./seen.ts";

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
			const saved = await saveRole(await body().catch(() => undefined), sid);
			return { status: "error" in saved && !("roles" in saved) ? 400 : 200, body: saved };
		})();
	},
});
export const hub = modelRolesHub();
