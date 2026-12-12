import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * brook 11-10: the tracker alone wakes the agent. pi-subagents' "Subagent needs attention" notices and its
 * idle/thinking/long-running nudges are turned off through its own settings (control.notifyOn: []), not a fork.
 * Its completion notices and supervisor questions are separate paths and still arrive.
 */
const DAY_MS = 86_400_000;
/** @public used by tests via jiti */
export function subagentConfigPath(): string {
	return join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "extensions", "subagent", "config.json");
}
export function quietSubagentAttention(path = subagentConfigPath()): void {
	let c: Record<string, any> = {};
	try { c = JSON.parse(readFileSync(path, "utf8")); } catch (e: any) { if (e?.code !== "ENOENT") return; }
	const control = c.control && typeof c.control === "object" ? c.control : {};
	const bridge = c.intercomBridge && typeof c.intercomBridge === "object" ? c.intercomBridge : {};
	const wait = c.waitTool && typeof c.waitTool === "object" ? c.waitTool : {};
	const capped = ["globalConcurrencyLimit", "maxActiveAsyncRunsPerSession", "maxSubagentSpawnsPerRun", "maxSubagentSpawnsPerSession"].some(k => k in c) || (c.parallel && typeof c.parallel === "object" && ("maxTasks" in c.parallel || "concurrency" in c.parallel));
	if (!capped && Array.isArray(control.notifyOn) && control.notifyOn.length === 0 && bridge.mode === "off" && wait.enabled === false && c.timeoutMs === DAY_MS && c.asyncWidget === false && c.toolActivation === "eager") return;
	c.control = { ...control, notifyOn: [] };
	// brook 11-10 (Codex model): helpers don't ask mid-task; no contact_supervisor bridge. They finish and report.
	c.intercomBridge = { ...bridge, mode: "off" };
	// The tracker's quiet checks are the wait; upstream's bg_wait tool stays off (config, not a patch, since 0.87).
	c.waitTool = { ...wait, enabled: false };
	// brook 11-10: no 30-min kill; 24 h is only a forgotten-run net (agents/*.md carry the same timeoutMs).
	c.timeoutMs = DAY_MS;
	// Phi draws the one-line subagent widget itself (plugins/subagents/subagent-widget.ts).
	c.asyncWidget = false;
	// 0.87 starts sessions with subagents_enable instead of subagent; the tool then vanished from Phi sessions (brook 11-10).
	c.toolActivation = "eager";
	// One-time cleanup: drop the subagent caps Phi used to write here (brook 11-09: no subagent ceiling).
	for (const k of ["globalConcurrencyLimit", "maxActiveAsyncRunsPerSession", "maxSubagentSpawnsPerRun", "maxSubagentSpawnsPerSession"]) delete c[k];
	if (c.parallel && typeof c.parallel === "object") { delete c.parallel.maxTasks; delete c.parallel.concurrency; if (!Object.keys(c.parallel).length) delete c.parallel; }
	try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(c, null, 2) + "\n"); } catch {}
}
