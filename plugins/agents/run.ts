// brook 12-14 (docs/agents.md, build step 4): the session side of workflows. Opt-in: nothing here starts a run unless
// someone asks (`/run`, the `run` tool, the page's "Run workflow…") and `agents.workflows` is on.
// - `finish`: registered only in a subagent (started by the hub with PHI_RUN=<run>:<state>:<token>); reports its result.
// - `/run <workflow> <goal>`: starts a run with this session as its parent; `/run` lists; status, answer, cancel.
// - `run` tool: the same for a session whose role turns it on. Registered inactive (`defaultActive: false`), so a plain session's tools do
//   not change; a role whose allowlist names `run` turns it on.
// The `subagent` tool (pi-subagents) is not touched.
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export const OFF = "workflows are off (set agents.workflows to true in ~/.phi/config.json)";
const RUN_ENTRY = "phi-run";

interface RunView { id: string; status: string; at: string; reason?: string; goal?: string; ask?: { question: string; options: string[] }; results?: unknown; error?: string }
type Body = RunView & { workflows?: { name: string; description: string }[] };
export interface Hub { (path: string, body?: unknown): Promise<{ status: number; body: Body }> }
/** The Phi hub's client. Its address and token file are the Phi app's (core/hub-paths.ts), read only when no port and token
 *  are given, so loading this file never needs the app. */
export const hubClient = (o: { port?: number; token?: string } = {}): Hub => async (path, body) => {
	const paths = o.port && o.token ? undefined : await import("../core/hub-paths.ts");
	const port = o.port ?? (Number(process.env.PHI_REMOTE_PORT) || paths!.remoteDefaultPort), token = o.token ?? readFileSync(paths!.remoteTokenPath, "utf8").trim();
	const res = await fetch(`http://${paths?.remoteHost ?? "127.0.0.1"}:${port}${path}`, {
		method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body),
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
	});
	return { status: res.status, body: await res.json().catch(() => ({})) as Body };
};

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], details: {}, ...(isError ? { isError } : {}) });
const unquote = (s: string) => s.trim().replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
const line = (r: RunView) => `${r.id}  ${r.status}${r.status === "running" ? ` at ${r.at}` : ""}${r.reason ? ` (${r.reason})` : ""}  ${String(r.goal ?? "").slice(0, 60)}${r.ask ? `\n  asks: ${r.ask.question} [${r.ask.options.join(", ")}]` : ""}`;

type Action = { action: string; workflow?: string; goal?: string; id?: string; option?: string; parent?: string; cwd?: string; by: "command" | "tool" };
type Said = { ok: boolean; text: string };
const said = (r: { status: number; body: Body }, ok: (b: Body) => string): Said => r.status === 200 ? { ok: true, text: ok(r.body) } : { ok: false, text: r.body.error ?? `hub answered ${r.status}` };

async function list(hub: Hub): Promise<Said> {
	const [w, r] = await Promise.all([hub("/api/agents/workflows"), hub("/api/agents/runs")]);
	const wfs = (w.body.workflows ?? []).map(x => `${x.name}: ${x.description}`).join("\n") || "none";
	const runs = Array.isArray(r.body) ? (r.body as RunView[]).slice(0, 8).map(line).join("\n") : "";
	return { ok: true, text: `Workflows:\n${wfs}${runs ? `\n\nRuns:\n${runs}` : ""}\n\n/run <workflow> <goal> starts one.` };
}

async function onRun(hub: Hub, a: Action): Promise<Said> {
	if (!a.id) return { ok: false, text: "which run? (an id from /run)" };
	const path = `/api/agents/runs/${encodeURIComponent(a.id)}`;
	const r = a.action === "status" ? await hub(path) : await hub(`${path}/${a.action}`, a.action === "answer" ? { option: a.option } : {});
	return said(r, b => line(b) + (a.action === "status" && b.results ? `\n\nResults: ${JSON.stringify(b.results, null, 1).slice(0, 4000)}` : ""));
}

/** Start a run or act on one; every path checks the switch first. */
export async function runAction(hub: Hub, a: Action, on: () => boolean | string): Promise<Said> {
	const allowed = on();
	if (allowed !== true) return { ok: false, text: typeof allowed === "string" ? allowed : OFF };
	try {
		if (a.action === "list") return await list(hub);
		if (a.action !== "start") return await onRun(hub, a);
		const r = await hub("/api/agents/runs", { workflow: a.workflow, goal: a.goal, parent: a.parent, cwd: a.cwd, by: a.by });
		return said(r, b => `Started ${b.id} (${b.at}). It runs in the hub; you get a note when it ends or needs you. /run status ${b.id}`);
	} catch (e) { return { ok: false, text: `the hub did not answer: ${(e as Error).message}` }; }
}

/** `/run` arguments -> an action. */
export function parseRun(args: string): { action: string; workflow?: string; goal?: string; id?: string; option?: string } {
	const s = args.trim(), [head = "", ...rest] = s.split(/\s+/);
	if (!s) return { action: "list" };
	if (head === "status" || head === "cancel") return { action: head, id: rest[0] };
	if (head === "answer") return { action: "answer", id: rest[0], option: rest[1] };
	return { action: "start", workflow: head, goal: unquote(s.slice(head.length)) };
}

export function registerRun(pi: ExtensionAPI, hub: Hub, on: () => boolean | string) {
	// PHI_RUN is read once and removed (a pi started from this session's bash is no subagent), kept as a session entry so
	// /reload and resume keep `finish`.
	let mine: { run: string; token: string } | undefined, finishRegistered = false;
	const envRun = process.env.PHI_RUN?.trim();
	delete process.env.PHI_RUN;
	pi.on("session_start", (_e, ctx) => {
		const saved = ctx.sessionManager.getEntries().filter(e => e.type === "custom" && e.customType === RUN_ENTRY).at(-1) as { data?: { run?: string } } | undefined;
		const v = envRun || saved?.data?.run, m = v ? /^([\w.-]+):([\w.-]+):([\w.-]+)$/.exec(v) : null;
		if (!m) return;
		mine = { run: m[1]!, token: m[3]! };
		if (envRun && envRun !== saved?.data?.run) pi.appendEntry(RUN_ENTRY, { run: envRun });
		if (!finishRegistered) { finishRegistered = true; registerFinish(); }
	});

	function registerFinish() {
		pi.registerTool({
			name: "finish",
			label: "Finish",
			description: "Report this task's result to the workflow run, once, when the task is done. `result` must have the shape the task asked for. If you cannot do the task, pass `failed` with why instead.",
			promptSnippet: "Report your task's result to the workflow run (once, at the end)",
			parameters: Type.Object({ result: Type.Optional(Type.Any({ description: "the result, shaped as the task asks" })), failed: Type.Optional(Type.String({ description: "why the task cannot be done" })) }),
			async execute(_id, p) {
				if (!mine) return text("this session is not part of a workflow run", true);
				try {
					const r = await hub(`/api/agents/runs/${mine.run}/finish`, { token: mine.token, ...(p.failed !== undefined ? { failed: p.failed } : { result: p.result }) });
					if (r.status === 200) return text("Recorded. Your part is done; stop here (this session closes).");
					return text(r.body.error ?? `the hub answered ${r.status}`, true);
				} catch (e) { return text(`the hub did not answer (${(e as Error).message}); try finish again`, true); }
			},
		});
	}

	const parentOf = (ctx: ExtensionContext) => ctx.sessionManager.getSessionId();
	pi.registerCommand("run", {
		description: "Run a workflow in the hub (opt-in, agents.workflows): /run <workflow> <goal>; /run lists; /run status|cancel <id>; /run answer <id> <option> (orphaned questions go to the run directory's current session/lead)",
		handler: async (args: string, ctx: ExtensionContext) => {
			const a = parseRun(args);
			const r = await runAction(hub, { ...a, parent: parentOf(ctx), cwd: ctx.cwd, by: "command" }, on);
			ctx.ui.notify(r.text, r.ok ? "info" : "error");
		},
	});

	pi.registerTool({
		name: "run",
		label: "Run workflow",
		description: "Start a workflow run in the hub (workflows.config.ts) with this session as its parent, or check one. Opt-in: needs agents.workflows on. Orphaned questions go to the run directory's current session or lead, who can answer or cancel.",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("list"), Type.Literal("start"), Type.Literal("status"), Type.Literal("answer"), Type.Literal("cancel")]),
			workflow: Type.Optional(Type.String()), goal: Type.Optional(Type.String()), id: Type.Optional(Type.String()), option: Type.Optional(Type.String()),
		}),
		defaultActive: false,
		async execute(_id, p, _s, _u, ctx) {
			const r = await runAction(hub, { ...p, parent: parentOf(ctx), cwd: ctx.cwd, by: "tool" }, on);
			return text(r.text, !r.ok);
		},
	});
}
