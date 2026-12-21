// /health on the phone page (brook 12-19): GET /api/health and /api/health/<view>[/<args>] answer the same sections the
// terminal shows (home.ts), as JSON; the relay forwards them. Read-only, from the cache.
import type { HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { realSources, view, VIEWS, type Sources } from "./home.ts";
import { devRepos } from "./dev-store.ts";
import { phiParts } from "./phi-parts.ts";

const PATH = /^\/api\/health(?:\/([\w.-]{1,40})(?:\/([\w .-]{1,40}))?)?$/;
export const relay: RelayRule = (path, method) => method === "GET" && PATH.test(path);
export const healthHub = (src?: () => Sources, now = () => Date.now()): HubPlugin => () => ({
	route(method, path) {
		const m = method === "GET" ? PATH.exec(path) : null;
		if (!m) return undefined;
		const args = [m[1] ?? "", decodeURIComponent(m[2] ?? "")].join(" ").trim();
		return { status: 200, body: { view: m[1] ?? "", views: ["", ...VIEWS], repos: devRepos().map(r => r.name), sections: view(args, (src ?? (() => realSources(phiParts())))(), now()) } };
	},
});
export const hub = healthHub();
