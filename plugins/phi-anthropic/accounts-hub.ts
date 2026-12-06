// Accounts on the phone: Kaji's numbers (same data: ~/.phi/config.json accounts, phi.db kv accounts-usage written by
// Kaji's quota.py and by phi-anthropic's poll; Codex from Kaji's ~/.helm/sessions cache), which account each
// session last ran on (a record: one route, one account, brook 11-09; no per-session pick). Never any token: only ids, labels and percents.
import type { HubPlugin } from "../core/hub-plugin.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { live } from "../account/route-decide.ts";
import { evidence, readEvents } from "../account/route-log.ts";
import { removeRegistration, choice, lastAccountUsed, rows, sessionAccounts, type AccountRow } from "../account/accounts.ts";

/** The account rows (data) plus what the failure log says: an account with a limit or login failure on record shows
 * when it may be tried again. The log is the only place that knows (plugins/account holds no rest times). */
export function accountRows(now = Date.now()): AccountRow[] {
	const failed = live(readEvents(process.env.PHI_HOME ?? join(homedir(), ".phi"), now), evidence(now), now);
	return rows(now).map(r => {
		const until = Math.max(0, ...failed.filter(e => e.account === r.id).map(e => e.until));
		return until ? { ...r, retryAt: until, retryEligible: now >= until && r.state !== "signedOut", resting: now < until } : r;
	});
}
export type { AccountRow };

export const accountsRelayAllowed = (path: string, method: string) =>
	method === "POST" && path === "/api/accounts/remove" || method === "GET" && path === "/api/accounts";

export const accountsHub = (): HubPlugin => _hub => ({
	route(method, path, body) {
		if (method === "POST" && path === "/api/accounts/remove") return (async () => {
			const input = await body();
			if (input?.confirm !== "unregister-only") return { status: 400, body: { error: "Confirm local unregistration; provider login and credentials will be kept." } };
			if (!removeRegistration(String(input?.id ?? ""))) return { status: 404, body: { error: "Unknown account" } };
			return { status: 200, body: { removed: true, credentialsKept: true } };
		})();
		if (method === "GET" && path === "/api/accounts") return { status: 200, body: { accounts: accountRows(), route: choice() } };
		return undefined;
	},
	summary(session) { const id = lastAccountUsed(session); return id ? { account: id } : undefined; },
	session(session) { const id = lastAccountUsed(session); return id ? { account: id } : undefined; },
});
export { sessionAccounts };
