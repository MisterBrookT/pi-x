// Writes this Pi session's events into the one system-wide log (state/, brook 11-06):
// started (name, cwd, model), model on every switch, busy/idle per agent run, ended on a real quit.
// brook 11-13 (agent measurement): plus one `tool` line per tool call (tool, short label, ms, ok), what an idle agent
// is waiting on, `reload`, and for a helper its run and parent. Never message text or a command's arguments.
// Writing only; a failure never touches the session.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostBridge, needsHost } from "../shared/host-services.ts";
import { backgroundState } from "../shared/background-state.ts";

/** What the Phi app lends this plugin (state/index.ts and state/agents.ts, delivered by plugins/state/host.ts). */
export interface StateHost {
	emit(kind: string, subject: string, event: string, o?: { fields?: Record<string, unknown> }): unknown;
	commandLabel(command: unknown): string;
}
/** The one line a missing host earns: the event log is the Phi app's, so plain Pi writes nothing (and reads nothing back). */
export const NO_LOG = needsHost("the session event log", "its system-wide state log under ~/.phi/state");

export default function state(pi: ExtensionAPI, opts: { emit?: StateHost["emit"] } = {}) {
	const bridge = hostBridge<StateHost>("state");
	// The host may load after this plugin, so it is asked at each write, not once.
	const write: StateHost["emit"] = (...a) => (opts.emit ?? bridge.get().emit)?.(...a);
	let id: string | undefined;
	const put = (event: string, fields: Record<string, unknown> = {}) => { if (!id) return; try { write("session", id, event, { fields }); } catch { /* never break a session */ } };
	const modelOf = (m: any) => m ? { model: String(m.id ?? null), provider: String(m.provider ?? null) } : { model: null, provider: null };
	let busy = false;
	// No notice at every start: plain Pi users asked for the package, not for a log they cannot see. The command says why.
	pi.registerCommand?.("state-log", { description: "Say whether this session's events reach the Phi state log", handler: async (_args, ctx) => {
		ctx.ui.notify(opts.emit || bridge.get().emit ? "state log: on, this session's events are written to the Phi state log" : `state log: off. ${NO_LOG}`, "info");
	} });
	pi.on("session_start", (e: any, ctx: any) => {
		bridge.bind(pi);
		id = ctx?.sessionManager?.getSessionId?.();
		last = "";
		busy = false;
		// The parent (brook 12-11: workers nest under the session that started them), the base's rule in
		// plugins/core/session-parent.ts (sessionParent; import it once the base pin has it): a helper's session file sits in
		// <parent session>/<run id>/run-<n>/, which names its run and parent; else a worker started from a session's bash
		// tool inherits PI_SESSION_ID (tmux's global env can carry a stale one: accepted). Its own id is no parent.
		const m = /_([\w-]+)\/([0-9a-f-]{36})\/run-(\d+)\/[^/]*$/.exec(String(ctx?.sessionManager?.getSessionFile?.() ?? ""));
		const env = process.env.PI_SESSION_ID?.trim(), parent = m ? m[1] : env && env !== id ? env : undefined;
		put("started", { name: pi.getSessionName?.() ?? null, cwd: ctx?.cwd ?? null, pid: process.pid, ...modelOf(ctx?.model), ...(e?.reason ? { reason: String(e.reason) } : {}), ...(parent ? { parent } : {}), ...(m ? { run: m[2], child: Number(m[3]) } : {}) });
	});
	// The selected model can be a router alias (auto / phi-auto); the reply says which model really answered.
	let last = "";
	const model = (m: { model: string | null; provider: string | null }, extra: Record<string, unknown> = {}) => { const k = `${m.provider}/${m.model}`; if (k === last) return; last = k; put("model", { ...m, ...extra }); };
	pi.on("model_select", (e: any) => model(modelOf(e.model), { selected: true }));
	pi.on("turn_end", (e: any) => { const m = e?.message; if (m?.role === "assistant" && m.model) model({ model: String(m.model), provider: m.provider ? String(m.provider) : null }, { answered: true }); });
	pi.on("agent_start", () => { busy = true; put("busy"); });
	// What an idle agent still has open: the gap until it works again is waiting, not rest.
	const open = () => { try { const s = backgroundState(pi); return [s.running ? "job" : "", s.subagents ? "subagent" : ""].filter(Boolean); } catch { return []; } };
	pi.on("agent_end", () => { busy = false; const o = open(); put("idle", o.length ? { open: o } : {}); });
	// The end event carries no arguments: the label is taken at the start.
	const started = new Map<string, { at: number; label: string }>();
	pi.on("tool_execution_start", (e: any) => { if (!e?.toolCallId) return; let label = ""; try { label = bridge.get().commandLabel?.(e?.args?.command) ?? ""; } catch { /* no label */ } started.set(String(e.toolCallId), { at: Date.now(), label }); });
	pi.on("tool_execution_end", (e: any) => {
		const t0 = started.get(String(e?.toolCallId)); started.delete(String(e?.toolCallId));
		const ms = typeof e?.durationMs === "number" ? Math.round(e.durationMs) : t0 ? Date.now() - t0.at : null, label = t0?.label;
		put("tool", { tool: String(e?.toolName ?? "unknown").slice(0, 40), ...(label ? { label } : {}), ms, ok: !e?.isError });
	});
	// A /reload or a restart onto a new release (PHI_RESTARTING, plugins/remote restartProcess) keeps the process, so the session
	// has not ended: readers would hide a live one (brook 12-24). A turn it cut off is no longer busy.
	pi.on("session_shutdown", (e: any) => {
		if (e?.reason === "reload" || process.env.PHI_RESTARTING === "1") { if (busy) put("idle"); put("reload", { midTurn: busy }); }
		else put("ended");
		id = undefined; started.clear();
	});
}
