// The Claude half of the usage poll. One process runs it: the always-running hub service (remote/hub/hub-service.ts).
import { refreshUsage, storedClaudeToken, type Account } from "../../packages/accountkit/index.ts";
import { readClaudeToken } from "./claude-auth.ts";

const RENEW_EVERY_MS = 60 * 60_000;
const tried = new Map<string, number>();

/**
 * Read % left for every enabled, signed-in Claude account. A stored login that has expired is renewed through Claude
 * Code, at most once an hour per account: without a login an account that hit a limit could never show it has quota
 * again. Switched-off accounts are never read or renewed.
 */
export const pollAccountUsage = (signal: AbortSignal, deps: { renew?: (configDir?: string) => Promise<string>; fetch?: typeof fetch; now?: () => number; minAgeMs?: number } = {}) =>
	refreshUsage({ signal, fetch: deps.fetch, minAgeMs: deps.minAgeMs, token: async (a: Account) => {
		const now = (deps.now ?? Date.now)();
		try { const t = await storedClaudeToken(a); if (t.expires > now + 120_000) return t.value; } catch { /* renew below */ }
		if (now - (tried.get(a.id) ?? 0) < RENEW_EVERY_MS) throw new Error("login expired");
		tried.set(a.id, now);
		return (deps.renew ?? readClaudeToken)(a.configDir);
	} });
