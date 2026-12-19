/**
 * /health agents classification (was /pulse) (brook 12-08: "see where agent time goes, so we know which workflow step to speed up").
 * One row per tool call; the category comes from the tool and its command. A wait (bash with `sleep N`, `--watch`,
 * `gh run watch`) gets a kind from what the same command polls. Whether a wait was needed or avoidable is decided
 * from its neighbours in the same session (rule in plugins/health/README.md and on `avoidable` below).
 */

export type Row = { session: string; at: number; tool: string; cat: string; kind: string; cmd: string; sec: number; out: string };

/** Bump when category() or waitKind() changes: the index is rebuilt (rows store their category). */
export const RULES = 1;

const WAIT_RE = /\bsleep\s+\d|--watch\b|\bgh run watch\b/;

/** What a wait polls: ci | deploy | dgx | tests | other. @public used by tests */
export function waitKind(cmd: string): string {
	if (/\bgh\b|(^|[;&|]\s*)pr\b/.test(cmd)) return "ci";
	if (/\/version|release|deploy|\blive\b/.test(cmd)) return "deploy";
	if (/\bssh\b|\bmk (status|logs|ps|ls|tail)\b/.test(cmd)) return "dgx";
	if (/\btest|pytest|npm run check/.test(cmd)) return "tests";
	return "other";
}

/** Category of one tool call. Waits are `wait:<kind>`. */
export function category(tool: string, cmd: string): { cat: string; kind: string } {
	if (tool === "edit" || tool === "write" || tool === "read") return { cat: "files", kind: "" };
	if (["subagent", "chat", "question", "bg_wait", "background", "job", "session", "check"].includes(tool)) return { cat: "agents/user", kind: "" };
	if (tool !== "bash") return { cat: "other tools", kind: "" };
	if (WAIT_RE.test(cmd)) { const kind = waitKind(cmd); return { cat: `wait:${kind}`, kind }; }
	if (/\bgit commit\b/.test(cmd)) return { cat: "commit hook", kind: "" };
	if (/npm run check|node --test|test-run|pytest|uv run.*test/.test(cmd)) return { cat: "local tests", kind: "" };
	if (/\bgh\b|bin\/pr\b|(^|[;&|]\s*)pr( |$)/.test(cmd)) return { cat: "PR/CI cmds", kind: "" };
	if (/\bssh\b/.test(cmd)) return { cat: "DGX ssh", kind: "" };
	return { cat: "bash", kind: "" };
}

/** A next action that uses the result of a wait of this kind. `other` waits are always treated as related. */
const RELATED: Record<string, RegExp> = {
	ci: /\bgh\b|(^|[;&|]\s*)pr\b|bin\/pr|git (pull|fetch|log|checkout|merge|rebase)/,
	deploy: /\/version|release|deploy|\blive\b|curl|launchctl/,
	dgx: /\bssh\b|\bmk\b|rsync|scp/,
	tests: /test|pytest|check/,
};
function related(kind: string, next: Row): boolean {
	if (kind === "other" || next.kind === kind) return true;
	if (kind === "tests" && next.cat === "files") return true;
	return RELATED[kind]?.test(next.cmd) ?? true;
}

const RUNNING_MS = 30 * 60_000;
/**
 * Avoidable waits of one session (rows sorted by `at`, model rows excluded). A wait is avoidable when either:
 * - overshoot: the previous tool call was a wait of the same kind and both returned the same output (digits ignored);
 * - idle: nothing else was running (no other call of the session overlaps it, no `background`/`subagent` call in the
 *   30 min before it) and the next tool call does not use the result (RELATED above). No next call (the turn ended,
 *   the agent reported) = needed.
 * Returns the reason per wait row index: "overshoot" | "idle" | "" (needed).
 */
export function avoidable(rows: Row[]): string[] {
	return rows.map((w, i) => {
		if (!w.kind) return "";
		const prev = rows[i - 1];
		if (prev && prev.kind === w.kind && prev.out && prev.out === w.out) return "overshoot";
		const end = w.at + w.sec * 1000;
		const busy = rows.some((r, j) => j !== i && r.at < end && r.at + r.sec * 1000 > w.at)
			|| rows.some((r) => (r.tool === "background" || r.tool === "job" || r.tool === "subagent") && r.at < w.at && w.at - r.at < RUNNING_MS);
		if (busy) return "";
		const next = rows.slice(i + 1).find((r) => r.at >= end - 1000);
		return next && !related(w.kind, next) ? "idle" : "";
	});
}

/** Short command pattern for the top-avoidable list: the poll without the sleep, digits as N. */
export const pattern = (r: Row) => `${r.kind}: ${r.cmd.replace(/\bsleep\s+\d+\s*(;|&&)?\s*/g, "").replace(/\d+/g, "N").replace(/\s+/g, " ").trim().slice(0, 40)}`;
