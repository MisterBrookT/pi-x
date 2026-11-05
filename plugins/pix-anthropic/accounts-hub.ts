// Accounts on the phone: Kaji's numbers (same files: ~/.pix/accounts.json, accounts-usage.json written by
// Kaji's quota.py and by pix-anthropic's poll; Codex from Kaji's ~/.helm/sessions cache), which account each
// session runs on, and moving a session to another account. Never any token: only ids, labels and percents.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HubPlugin } from "../core/hub-plugin.ts";
import { accounts, inventory, outcomes, removeRegistration, choice, ready, sessionAccount, sessionAccounts, setSessionAccount, usage } from "./accountkit.ts";

const STALE_MS = 15 * 60_000; // Kaji's AccountRouting.staleAfterMs
const helm = () => process.env.PIX_HELM_SESSIONS ?? join(homedir(), ".helm", "sessions");
const readJson = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } };

export interface AccountRow { id: string; label: string; provider: "claude" | "codex"; left?: number; resetsAt?: string; window?: "5h" | "week"; state: "ok" | "signedOut" | "unknown" | "stale"; resting?: boolean; observedAt?: number; lastResponse?: { status: number; reason: string; at: number }; retryAt?: number; retryEligible?: boolean; canSwitch: boolean }

/** Binding window like Kaji: the tighter of 5-hour and weekly (% left = 100 - used), with its reset. */
function binding(l: any): { left?: number; resetsAt?: string; window?: "5h" | "week" } {
	let out: { left?: number; resetsAt?: string; window?: "5h" | "week" } = {};
	for (const [k, w] of [["five_hour", "5h"], ["seven_day", "week"]] as const) {
		const used = l?.[`${k}_used_percent`];
		if (typeof used !== "number") continue;
		const left = Math.max(0, 100 - used);
		if (out.left === undefined || left < out.left) {
			const r = l[`${k}_resets_at`];
			out = { left, window: w, ...(r !== undefined ? { resetsAt: typeof r === "number" ? new Date(r * 1000).toISOString() : String(r) } : {}) };
		}
	}
	return out;
}

export function accountRows(now = Date.now()): AccountRow[] {
	const u = usage();
	const health = outcomes();
	const rows: AccountRow[] = inventory().filter(a => !a.disabled).map(a => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const x = u[a.id], cache = provider === "claude" ? readJson(join(helm(), a.configDir ? `claude-limits-${a.id}-cache.json` : "claude-limits-cache.json")) : undefined;
		const b = binding(cache);
		const left = x?.left ?? b.left, isReady = ready(a);
		const state = !isReady ? "signedOut" : left === undefined ? "unknown" : !x?.checkedAt || now - x.checkedAt > STALE_MS ? "stale" : "ok";
		const last = health[a.id], retryAt = x?.coolUntil;
		return { id: a.id, label: a.label, provider, ...(left !== undefined ? { left } : {}), ...(x?.resetsAt ?? b.resetsAt ? { resetsAt: x?.resetsAt ?? b.resetsAt } : {}), ...(b.window ? { window: b.window } : {}), state,
			...(x?.checkedAt ? { observedAt: x.checkedAt } : {}),
			...(last ? { lastResponse: { status: last.status, reason: last.reason, at: last.at } } : {}),
			...(retryAt ? { retryAt, retryEligible: now >= retryAt && isReady, resting: now < retryAt } : {}), canSwitch: provider === "claude" && isReady };
	});
	return rows;
}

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
