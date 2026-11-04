import { plan, refreshUsage, storedClaudeToken } from "./accountkit.ts";
import { readClaudeToken } from "./claude-auth.ts";

/** Refresh % left for every logged-in account (not only the first planned one), so an exhausted or newly added
 * one gets real numbers. The current account may renew its token through Claude Code; the others use their stored
 * token only (no CLI run per account) and are skipped while it is expired. */
export async function pollAccountUsage(signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();
	const current = plan()[0]?.id;
	await refreshUsage({
		signal,
		token: async a => {
			if (a.id === current) return readClaudeToken(a.configDir);
			const t = await storedClaudeToken(a);
			if (t.expires <= Date.now()) throw new Error("login expired");
			return t.value;
		},
	});
}
