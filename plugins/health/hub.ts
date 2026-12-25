// /health on the phone page (brook 12-19): GET /api/health and /api/health/<view>[/<args>] answer the same sections the
// terminal shows (home.ts), as JSON; the relay forwards them. Read-only: the last saved result (saved-views.ts).
import type { HubPlugin, RelayRule } from "../shared/hub-plugin.ts";
import { VIEWS } from "./home.ts";
import { savedView } from "./saved-views.ts";
import type { Section } from "./view.ts";
import { devRepos } from "./dev-store.ts";

const PATH = /^\/api\/health(?:\/([\w.-]{1,40})(?:\/([\w .-]{1,40}))?)?$/;
export const relay: RelayRule = (path, method) => method === "GET" && PATH.test(path);
export const healthHub = (show: (args: string) => Section[] = savedView): HubPlugin => () => ({
	route(method, path) {
		const m = method === "GET" ? PATH.exec(path) : null;
		if (!m) return undefined;
		const args = [m[1] ?? "", decodeURIComponent(m[2] ?? "")].join(" ").trim();
		return { status: 200, body: { view: m[1] ?? "", views: ["", ...VIEWS], repos: devRepos().map(r => r.name), sections: show(args) } };
	},
});
export const hub = healthHub();
