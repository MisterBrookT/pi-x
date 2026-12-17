/**
 * brook 11-10: a quiet check on a helper is a look, not "still running": what is it doing?
 * Facts only (brook 11-10, phi-vs-codex-timing.md): no "stuck" verdict; the parent decides at the 30→60 checks.
 * Reads the run's own status.json (pi-subagents writes it), so the check needs no extra tool call.
 */
import { readFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const runsDir = () => process.env.PHI_SUBAGENT_RUNS_DIR ?? join(tmpdir(), `pi-subagents-uid-${userInfo().uid}`, "async-subagent-runs");

/** One line: last activity, turns, the last 3 tool calls. */
export function subagentSnapshot(id: string, now = Date.now(), dir = runsDir()): string {
	let s: any;
	try { s = JSON.parse(readFileSync(join(dir, id, "status.json"), "utf8")); } catch { return ""; }
	const step = s.steps?.[s.currentStep ?? 0] ?? s.steps?.[0] ?? {};
	const last = step.lastActivityAt ?? s.lastActivityAt;
	const idle = typeof last === "number" ? Math.round((now - last) / 60_000) : undefined;
	const parts = [
		idle !== undefined ? `last activity ${idle} min ago` : "",
		typeof step.turnCount === "number" ? `${step.turnCount} turns` : "",
	].filter(Boolean);
	// brook 11-18: metadata only; the main agent looks at the work itself (see the check line in check-clock.ts).
	return parts.length ? ` ${parts.join("; ")}.` : "";
}
