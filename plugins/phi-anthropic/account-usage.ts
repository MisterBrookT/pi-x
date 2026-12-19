// The Claude half of the usage poll. One process runs it: the always-running hub service (remote/hub/hub-service.ts).
import { refreshUsage, storedClaudeToken, type Account } from "../account/accounts.ts";

/**
 * Read % left for every enabled, signed-in Claude account with its stored login. It never renews: brook 12-19, the hub's
 * renewal job (account/claude-renew.ts, every 5 min) keeps each login current, so one path renews. An ended or expired
 * login fails the reading ("login expired"), which the row shows. Switched-off accounts are never read.
 */
export const pollAccountUsage = (signal: AbortSignal, deps: { fetch?: typeof fetch; now?: () => number; minAgeMs?: number } = {}) =>
	refreshUsage({ signal, fetch: deps.fetch, minAgeMs: deps.minAgeMs, token: async (a: Account) => {
		const t = await storedClaudeToken(a);
		if (t.expires <= (deps.now ?? Date.now)()) throw new Error("login expired");
		return t.value;
	} });
