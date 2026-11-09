// Accounts on the phone: Kaji's numbers (same files: ~/.pix/accounts.json, accounts-usage.json written by
// Kaji's quota.py and by pix-anthropic's poll; Codex from Kaji's ~/.helm/sessions cache), which account each
// session last ran on (a record: one route, one account, brook 11-09; no per-session pick). Never any token: only ids, labels and percents.
import type { HubPlugin } from "../core/hub-plugin.ts";
import { removeRegistration, choice, lastAccountUsed, rows, sessionAccounts, type AccountRow } from "../../packages/accountkit/index.ts";

/** The rows now live in accountkit (`rows()`); this name stays for old imports. */
export const accountRows = rows;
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
