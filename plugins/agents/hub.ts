// brook 12-14 (docs/agents.md, build step 3): the agents plugin's hub side. Routes under /api/agents; the runner
// (runner.ts) exists only while `agents.workflows` is on: with it off every route but the workflow list answers
// "workflows are off", and nothing is created (no run store, no timer, no session).
//   GET  /api/agents/workflows                -> { on, workflows: [{ name, description }] }
//   GET  /api/agents/runs, /api/agents/runs/<id>
//   POST /api/agents/runs                      { workflow, goal, parent?, cwd?, by? }  start a run
//   POST /api/agents/runs/<id>/finish          { token, result } | { token, failed }  (the `finish` tool)
//   POST /api/agents/runs/<id>/heartbeat       { token }
//   POST /api/agents/runs/<id>/error           { token, error: crashed | failed | bad_result }
//   POST /api/agents/runs/<id>/answer          { option, token? }
//   POST /api/agents/runs/<id>/cancel          { reason? }
import type { HubContext, HubPlugin, HubRouteResult, RelayRule } from "../shared/hub-plugin.ts";
import { ConfigError, loadAgents, loadWorkflows, type Agents, type Workflows } from "./config.ts";
import { createRunner, type Runner, type RunnerOptions } from "./runner.ts";
import { workflowsOn } from "./settings.ts";
import { tmuxSessions, type Sessions } from "./tmux.ts";

export interface AgentsHubOptions extends Partial<Omit<RunnerOptions, "ctx">> {
	enabled?: () => boolean;
	sessions?: Sessions;
	load?: () => Promise<{ agents: Agents; workflows: Workflows }>;
	/** Tests read the runner (undefined while off). */
	onRunner?: (r: Runner | undefined) => void;
}

const RUN = /^\/api\/agents\/runs\/([\w.-]{1,80})(?:\/(finish|heartbeat|error|answer|cancel))?$/;
const OFF: HubRouteResult = { status: 403, body: { error: "workflows are off (set agents.workflows to true in ~/.phi/config.json)", off: true } };
const ERRORS = new Set(["crashed", "failed", "bad_result"]);

export const agentsHub = (o: AgentsHubOptions = {}): HubPlugin => (ctx: HubContext) => {
	const enabled = o.enabled ?? workflowsOn;
	const load = o.load ?? (async () => ({ agents: await loadAgents(), workflows: await loadWorkflows() }));
	let runner: Runner | undefined;
	const get = (): Runner | undefined => {
		if (runner || !enabled()) return runner;
		runner = createRunner({ ...o, ctx, sessions: o.sessions ?? tmuxSessions(), load, hubPort: o.hubPort ?? (() => Number(process.env.PHI_REMOTE_PORT) || undefined) });
		runner.resume();
		o.onRunner?.(runner);
		return runner;
	};
	get(); // on at hub start: replay open runs and reattach now

	async function workflows(): Promise<HubRouteResult> {
		const on = enabled();
		// A config that does not load is an error the page and /run can show, never an empty list.
		let wfs: Workflows = {};
		if (on) try { wfs = (await load()).workflows; } catch (e) { return { status: 500, body: { on, workflows: [], error: (e as Error).message } }; }
		return { status: 200, body: { on, workflows: Object.entries(wfs).map(([name, w]) => ({ name, description: w.description ?? "" })) } };
	}
	async function act(r: Runner, id: string, verb: string, body: () => Promise<unknown>): Promise<HubRouteResult> {
		const b = (await body() ?? {}) as Record<string, unknown>, token = String(b.token ?? "");
		switch (verb) {
			case "finish": return r.finish(id, b as { token?: string; result?: unknown; failed?: string });
			case "heartbeat": return r.heartbeat(id, token);
			case "error": return ERRORS.has(String(b.error)) ? r.error(id, token, b.error as "crashed") : { status: 400, body: { error: "error must be crashed, failed or bad_result" } };
			case "answer": return r.answer(id, b.token === undefined ? undefined : token, String(b.option ?? ""));
			default: return r.cancel(id, typeof b.reason === "string" ? b.reason : undefined);
		}
	}
	async function runs(r: Runner, method: string, path: string, body: () => Promise<unknown>): Promise<HubRouteResult | undefined> {
		if (path === "/api/agents/runs") return method === "GET" ? { status: 200, body: r.list() } : method === "POST" ? r.start(await body() as Parameters<Runner["start"]>[0] ?? {}) : undefined;
		const m = RUN.exec(path);
		if (!m) return undefined;
		const id = m[1]!, verb = m[2];
		if (!verb && method === "GET") { const run = r.get(id); return run ? { status: 200, body: run } : { status: 404, body: { error: `no run ${id}` } }; }
		return method === "POST" && verb ? act(r, id, verb, body) : undefined;
	}

	return {
		async route(method, path, body) {
			if (!path.startsWith("/api/agents/")) return undefined;
			if (method === "GET" && path === "/api/agents/workflows") return workflows();
			const r = get();
			if (!r) return OFF;
			try { return await runs(r, method, path, body); }
			catch (e) { if (e instanceof ConfigError) return { status: 400, body: { error: e.message } }; throw e; }
		},
		close() { runner?.close(); runner = undefined; o.onRunner?.(undefined); },
	};
};

/** From the phone: list, start, answer and cancel. finish, heartbeat and error come only from the Mac's own sessions. */
export const relay: RelayRule = (path, method) =>
	(method === "GET" && (path === "/api/agents/workflows" || path === "/api/agents/runs" || RUN.test(path) && !RUN.exec(path)![2])) ||
	(method === "POST" && (path === "/api/agents/runs" || /^\/api\/agents\/runs\/[\w.-]{1,80}\/(answer|cancel)$/.test(path)));
export const hub = agentsHub();
