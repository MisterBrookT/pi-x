// Accounts on the phone: Kaji's numbers (same files: ~/.pix/accounts.json, accounts-usage.json written by
// Kaji's quota.py and by pix-anthropic's poll; Codex from Kaji's ~/.helm/sessions cache), which account each
// session runs on, and moving a session to another account. Never any token: only ids, labels and percents.
import type { HubPlugin } from "../core/hub-plugin.ts";
import { accounts, removeRegistration, choice, ready, rows, sessionAccount, sessionAccounts, setSessionAccount, type AccountRow } from "../../packages/accountkit/index.ts";

/** The rows now live in accountkit (`rows()`); this name stays for old imports. */
export const accountRows = rows;
export type { AccountRow };

export const accountsRelayAllowed = (path: string, method: string) =>
	method === "POST" && path === "/api/accounts/remove" || method === "GET" && path === "/api/accounts" || method === "POST" && /^\/api\/sessions\/[a-zA-Z0-9_-]+\/account$/.test(path);

export const accountsHub = (): HubPlugin => hub => ({
	route(method, path, body) {
		if (method === "POST" && path === "/api/accounts/remove") return (async () => {
			const input = await body();
			if (input?.confirm !== "unregister-only") return { status: 400, body: { error: "Confirm local unregistration; provider login and credentials will be kept." } };
			if (!removeRegistration(String(input?.id ?? ""))) return { status: 404, body: { error: "Unknown account" } };
			return { status: 200, body: { removed: true, credentialsKept: true } };
		})();
		if (method === "GET" && path === "/api/accounts") return { status: 200, body: { accounts: accountRows(), route: choice() } };
		const m = method === "POST" ? /^\/api\/sessions\/([a-zA-Z0-9_-]+)\/account$/.exec(path) : null;
		if (!m) return undefined;
		return (async () => {
			const v = String((await body())?.account ?? "");
			if (v !== "auto" && !accounts().some(a => a.id === v && ready(a))) return { status: 400, body: { error: "unknown account" } };
			// Takes effect on the session's next request; a running turn keeps its current request.
			setSessionAccount(m[1]!, v === "auto" ? { pin: undefined } : { pin: v, active: v });
			hub.refreshSession(m[1]!);
			return { status: 200, body: { account: sessionAccount(m[1]!) } };
		})();
	},
	summary(session) { const a = sessionAccount(session); return a.id ? { account: a.id, accountPinned: a.pinned } : undefined; },
	session(session) { const a = sessionAccount(session); return a.id ? { account: a.id, accountPinned: a.pinned } : undefined; },
});
export { sessionAccounts };
