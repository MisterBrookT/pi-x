import { emit as emitState, mirror } from "../../state/index.ts";
/**
 * account: the accounts as data. It never picks one.
 *
 * Accounts are Claude Code and Codex logins on this Mac, one config dir each. brook 11-20: ~/.phi/config.json (hand-edited)
 * lists them under "accounts" and holds the pin under "route" ({claude, codex}: "auto" or an account id). Code-written
 * records are phi.db kv: "accounts-usage" (last usage reading per account), "accounts-health" (the last answer each gave),
 * "session-accounts" (the account each session last ran on). Which account a request uses is decided in one place,
 * route-decide.ts, from this data and the failure log.
 */

import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Account { id: string; label: string; provider?: string; configDir?: string; dir?: string; disabled?: boolean; disabledReason?: string; disabledAt?: number }
export interface Usage { left?: number; resetsAt?: string; fiveHourLeft?: number; fiveHourResetsAt?: string; sevenDayLeft?: number; sevenDayResetsAt?: string; checkedAt?: number }

import { kvGet, kvSet } from "../core/phidb.ts";
import { patchConfig, readConfigStrict } from "../core/config.ts";
const read = <T>(k: string, d: T): T => kvGet<T>(k, d);
const write = (k: string, v: unknown) => kvSet(k, v);

const DEFAULTS: Account[] = [
	{ id: "mbench", label: "mbench", configDir: join(homedir(), ".claude-mbench") },
	{ id: "own", label: "brook" },
];
/** No file: the two built-in logins. A file that cannot be read: no accounts, so a switched-off one is never used by mistake. */
export const inventory = (): Account[] => {
	const { data, bad } = readConfigStrict();
	if (bad) return [];
	if (data.accounts === undefined) return DEFAULTS;
	return Array.isArray(data.accounts) ? data.accounts as Account[] : [];
};
/** The email a login is signed in as, read from the login itself (never stored): Claude's .claude.json oauthAccount,
 * Codex's id token in auth.json. Undefined when it cannot be read. */
export function loginEmail(a: Account): string | undefined {
	try {
		if (a.provider === "codex") {
			const token = JSON.parse(readFileSync(join(a.dir ?? join(homedir(), ".codex"), "auth.json"), "utf8"))?.tokens?.id_token;
			const part = typeof token === "string" ? token.split(".")[1] : undefined;
			const email = part ? JSON.parse(Buffer.from(part, "base64url").toString("utf8"))?.email : undefined;
			return typeof email === "string" ? email : undefined;
		}
		const email = JSON.parse(readFileSync(join(a.configDir ?? homedir(), ".claude.json"), "utf8"))?.oauthAccount?.emailAddress;
		return typeof email === "string" ? email : undefined;
	} catch { return undefined; }
}
/** Unregister locally only: leaves provider login, Keychain, auth files and profile folders untouched. */
export function removeRegistration(id: string): boolean {
	const list = inventory(); if (!list.some(a => a.id === id)) return false;
	patchConfig(c => { c.accounts = list.filter(a => a.id !== id); });
	return true;
}
/** Which login family a routing call is about. Claude is the default everywhere, so existing callers are unchanged. */
export type Provider = "claude" | "codex";
/** Logins of one provider. Claude never sees a Codex entry and the reverse. */
export const accounts = (provider: Provider = "claude"): Account[] =>
	inventory().filter(a => provider === "claude" ? !a.provider || a.provider === "claude" : a.provider === provider);
const routeEnv = (p: Provider) => p === "claude" ? process.env.PHI_CLAUDE_ROUTE : process.env.PHI_CODEX_ROUTE;
/** kv session-accounts key: Claude keeps the bare session id (existing data), others are prefixed. */
const sessionKey = (p: Provider, session: string) => p === "claude" ? session : `${p}:${session}`;

export function choice(provider: Provider = "claude"): string {
	const v = (routeEnv(provider) ?? String(readConfigStrict().data.route?.[provider] ?? "")).trim();
	return accounts(provider).some(a => a.id === v) ? v : "auto";
}
export function setChoice(v: string, provider: Provider = "claude"): void { patchConfig(c => { c.route = { ...(c.route ?? {}), [provider]: v }; }); }
/** Width of a % left band for auto (config.json "band", default 25). */
export const bandWidth = (): number => { const b = readConfigStrict().data.band; return typeof b === "number" && b > 0 && b <= 100 ? b : 25; };

export const usage = (): Record<string, Usage> => read("accounts-usage", {});
/** A usage reading. One process writes these: the always-running hub service (plugins/remote/hub/usage-poll.ts). */
export function recordUsage(id: string, u: Usage): void {
	const at = Date.now(), all = usage() as Record<string, Usage & { coolUntil?: number }>;
	for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k]; // pointers of older code
	const { coolUntil: _old, ...prev } = all[id] ?? {};
	all[id] = { ...prev, ...u, checkedAt: at }; write("accounts-usage", all);
	accountEvent(id, "usage", { left: u.left ?? null, resetsAt: u.resetsAt ?? null, checkedAt: at });
}
/** Drop the reading of an account that was removed. */
export function forgetUsage(id: string): void {
	const all = usage() as Record<string, unknown>;
	delete all[id]; for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k];
	write("accounts-usage", all);
}
/** Mirror into the one event log (state/, kind=account). Never under a test without its own STATE_EVENTS root. */
function accountEvent(id: string, event: "usage", fields: Record<string, unknown>) {
	if (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS) return;
	try { emitState("account", id.replace(/[\/\\]/g, "_") || "unknown", event, { source: "accountkit", fields }); } catch { /* the usage file is the record */ }
}

/** A profile is ready once its Claude Code login exists (own always is). Claude Code writes .claude.json on first
 * launch, before any login, so the file alone is not a login: it must carry oauthAccount (brook 11-04: a never-logged-in
 * profile listed as ready cost an hour). A login whose stored credential has ended is signed out (brook 11-27). */
export function ready(a: Account): boolean {
	if (a.disabled) return false;
	if (a.provider === "codex") return !!a.dir && existsSync(join(a.dir, "auth.json"));
	if (loginState(a).ended) return false;
	if (!a.configDir) return true;
	if (existsSync(join(a.configDir, ".credentials.json"))) return true;
	try { return !!JSON.parse(readFileSync(join(a.configDir, ".claude.json"), "utf8"))?.oauthAccount; } catch { return false; }
}

export function claudeKeychainService(configDir?: string): string {
	return configDir ? `Claude Code-credentials-${crypto.createHash("sha256").update(resolve(configDir)).digest("hex").slice(0, 8)}` : "Claude Code-credentials";
}
/** Anthropic logins have a fixed end (~30 days after `claude auth login`); refreshing never extends it. Ended: Claude
 * Code's loginEnded mark (or ours after invalid_grant), emptied tokens, or refreshTokenExpiresAt in the past. */
export function loginEnded(o: Record<string, any> | undefined, now = Date.now()): boolean {
	if (!o || typeof o !== "object") return true;
	if (o.loginEnded) return true;
	if (!o.accessToken && !o.refreshToken) return true;
	return typeof o.refreshTokenExpiresAt === "number" && o.refreshTokenExpiresAt > 0 && o.refreshTokenExpiresAt <= now;
}
/** Read-only: the stored Claude credential JSON (file, else keychain), or undefined when there is none. Never logged. */
function storedClaudeCredential(a: Account): string | undefined {
	const file = join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json");
	if (existsSync(file)) return readFileSync(file, "utf8");
	if (process.platform !== "darwin") return undefined;
	try { return execFileSync("security", ["find-generic-password", "-s", claudeKeychainService(a.configDir), "-w"], { encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }); }
	catch { return undefined; } // no item (or keychain hiccup): fall back to the profile files
}
export interface LoginState { ended: boolean; loginEndsAt?: number }
const loginCache = new Map<string, { at: number; state: LoginState }>();
/** Whether a Claude login has ended, and when it will (refreshTokenExpiresAt). Cached 30 s: routing asks per request. */
export function loginState(a: Account, now = Date.now()): LoginState {
	if (a.provider === "codex") return { ended: false };
	const key = a.configDir ? resolve(a.configDir) : "";
	const hit = loginCache.get(key);
	if (hit && now - hit.at < 30_000) return hit.state;
	let state: LoginState = { ended: false };
	const raw = storedClaudeCredential(a);
	if (raw !== undefined) {
		let o: any; try { o = raw.trim() ? JSON.parse(raw)?.claudeAiOauth ?? null : null; } catch { o = null; }
		// null: no OAuth login in it (blank, unparsable, other keys): no verdict here, the profile files decide.
		if (o !== null) state = { ended: loginEnded(o, now), ...(typeof o?.refreshTokenExpiresAt === "number" && o.refreshTokenExpiresAt > 0 ? { loginEndsAt: o.refreshTokenExpiresAt } : {}) };
	}
	loginCache.set(key, { at: now, state });
	return state;
}
/** Forget cached login states (after a refresh wrote a new credential). */
export const forgetLoginStates = () => loginCache.clear();

/** Disabled/unready profiles and a recent OAuth organization denial are not usable logins. */
export function routable(a: Account, now = Date.now()): boolean {
	const health = outcomes()[a.id];
	if (health?.reason === "dead" && health.loginMtime === loginMtime(a)) return false;
	return ready(a) && !(health?.reason === "oauth_org_denied" && Number.isFinite(health.at) && now < health.at + 6 * 3600_000);
}

/** A record, not a choice (brook 11-09): `active` = the account a session's last request actually ran on.
 * A legacy `pin` field is ignored and dropped on the next write. phi.db kv "session-accounts" */
export interface SessionAccount { active?: string; at?: number }
export const sessionAccounts = (): Record<string, SessionAccount> => read("session-accounts", {});
export function recordAccountUsed(session: string, id: string, provider: Provider = "claude"): void {
	const k = sessionKey(provider, session), all = sessionAccounts() as Record<string, SessionAccount & { pin?: string }>;
	const { pin: _legacy, ...prev } = all[k] ?? {};
	const cur = { ...prev, active: id, at: Date.now() };
	all[k] = cur;
	// Keep the file small: newest 300 sessions.
	const keep = Object.entries(all).sort((x, y) => (y[1].at ?? 0) - (x[1].at ?? 0)).slice(0, 300);
	write("session-accounts", Object.fromEntries(keep));
	mirror("session", session, "account", { provider, active: id }, "accountkit");
}
/** The account a session's last request actually ran on, if that account is still usable. */
export function lastAccountUsed(session: string, provider: Provider = "claude", now = Date.now()): string | undefined {
	const id = sessionAccounts()[sessionKey(provider, session)]?.active;
	return id && accounts(provider).some(a => a.id === id && routable(a, now)) ? id : undefined;
}

export interface AccountOutcome { status: number; reason: "ok" | "quota" | "oauth_org_denied" | "unauthorized" | "dead" | "other"; requestId?: string; at: number; loginMtime?: number }
/** mtime of a login file (Codex auth.json, Claude .credentials.json); 0 when missing. */
export function loginMtime(a: Account): number {
	try { return statSync(a.provider === "codex" ? join(a.dir ?? join(homedir(), ".codex"), "auth.json") : join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json")).mtimeMs; } catch { return 0; }
}
/** brook 12-05: a refused login marks the account dead: not routable until its login file changes (a new login). */
export function markDead(a: Account): void {
	const all = outcomes();
	all[a.id] = { status: 401, reason: "dead", at: Date.now(), loginMtime: loginMtime(a) };
	write("accounts-health", all);
}
/** Clears the dead mark after the account answered; true when it was dead (its alert can close). */
export function markAlive(id: string): boolean {
	const all = outcomes();
	if (all[id]?.reason !== "dead") return false;
	all[id] = { status: 200, reason: "ok", at: Date.now() };
	write("accounts-health", all);
	return true;
}
/** Last response per account, metadata only. No response bodies or credential material. */
export const outcomes = (): Record<string, AccountOutcome> => read("accounts-health", {});
/** Note the last answer an account gave. Data only: routable() reads the organization denial from it. */
export function noteOutcome(id: string, status: number, reason: AccountOutcome["reason"], requestId?: string | null): void {
	const all = outcomes();
	all[id] = { status, reason, at: Date.now(), ...(requestId && /^[A-Za-z0-9_-]{1,200}$/.test(requestId) ? { requestId } : {}) };
	write("accounts-health", all);
	mirror("account", id, "outcome", { status, reason, requestId: all[id]!.requestId ?? null }, "accountkit");
}
/** % left from Anthropic's /api/oauth/usage: the tighter of the 5-hour and weekly windows. */
export function leftFromUsage(d: Record<string, { utilization?: number | null; resets_at?: string } | unknown>): Usage {
	let left: number | undefined, resetsAt: string | undefined;
	const at: Record<string, string | undefined> = {}, each: Record<string, number | undefined> = {};
	for (const k of ["five_hour", "seven_day"]) {
		const w = d[k] as { utilization?: number | null; resets_at?: string } | null;
		at[k] = w?.resets_at ?? undefined;
		if (w && typeof w.utilization === "number") { const l = Math.max(0, 100 - w.utilization); each[k] = l; if (left === undefined || l < left) { left = l; resetsAt = w.resets_at; } }
	}
	return { left, resetsAt, ...(each.five_hour !== undefined ? { fiveHourLeft: each.five_hour } : {}), ...(at.five_hour ? { fiveHourResetsAt: at.five_hour } : {}),
		...(each.seven_day !== undefined ? { sevenDayLeft: each.seven_day } : {}), ...(at.seven_day ? { sevenDayResetsAt: at.seven_day } : {}) };
}

/** % left from ChatGPT's backend-api/wham/usage: the tighter of its windows (5h and/or weekly); 0 once a limit is reached. */
export function leftFromCodexUsage(d: { rate_limit?: { limit_reached?: boolean; primary_window?: { used_percent?: number; reset_at?: number } | null; secondary_window?: { used_percent?: number; reset_at?: number } | null } | null }): Usage {
	let left: number | undefined, resetsAt: string | undefined;
	const rl = d?.rate_limit, out: Usage = {};
	// primary = the 5-hour window, secondary = the weekly one.
	for (const [w, name] of [[rl?.primary_window, "fiveHour"], [rl?.secondary_window, "sevenDay"]] as const) {
		if (w && typeof w.used_percent === "number") {
			const l = Math.max(0, 100 - w.used_percent), at = typeof w.reset_at === "number" ? new Date(w.reset_at * 1000).toISOString() : undefined;
			out[`${name}Left`] = l; if (at) out[`${name}ResetsAt`] = at;
			if (left === undefined || l < left) { left = l; resetsAt = at; }
		}
	}
	if (rl?.limit_reached) left = 0;
	return { left, resetsAt, ...out };
}

/** Stored Claude Code OAuth token of a profile, read-only: <configDir>/.credentials.json, else the macOS keychain
 * item Claude Code uses. Never renews (no claude run); the value never leaves the caller. */
export async function storedClaudeToken(a: Account): Promise<{ value: string; expires: number }> {
	const raw = storedClaudeCredential(a);
	const o = raw ? JSON.parse(raw)?.claudeAiOauth : undefined;
	if (loginEnded(o) || typeof o?.accessToken !== "string" || typeof o?.expiresAt !== "number") throw new Error("no login");
	return { value: o.accessToken, expires: o.expiresAt };
}

export interface UsageResult { id: string; status: "updated" | "fresh" | "failed"; error?: string }
/**
 * Refresh % left for every Claude account that has credentials, not just the first planned one, so an exhausted
 * second account and a newly added one get real numbers. Accounts checked within minAgeMs are skipped; one
 * failure never stops the others. token(a) is the caller's credential adapter (default: stored token, no renewal).
 */
export async function refreshUsage(options: { token?: (a: Account) => Promise<string>; fetch?: typeof fetch; signal?: AbortSignal; minAgeMs?: number; url?: string } = {}): Promise<UsageResult[]> {
	const minAge = options.minAgeMs ?? 4 * 60_000, get = options.fetch ?? fetch;
	const url = options.url ?? process.env.PHI_ACCOUNTKIT_USAGE_URL ?? "https://api.anthropic.com/api/oauth/usage";
	const token = options.token ?? (async (a: Account) => { const t = await storedClaudeToken(a); if (t.expires <= Date.now()) throw new Error("login expired"); return t.value; });
	const out: UsageResult[] = [];
	for (const a of accounts("claude").filter(a => routable(a))) {
		options.signal?.throwIfAborted();
		if (Date.now() - (usage()[a.id]?.checkedAt ?? 0) < minAge) { out.push({ id: a.id, status: "fresh" }); continue; }
		try {
			const r = await get(url, { headers: { Authorization: `Bearer ${await token(a)}`, "anthropic-beta": "oauth-2025-04-20" }, signal: options.signal });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const u = leftFromUsage(await r.json() as Record<string, unknown>);
			recordUsage(a.id, u);
			out.push({ id: a.id, status: "updated" });
		} catch (e) {
			if (options.signal?.aborted) throw e;
			out.push({ id: a.id, status: "failed", error: e instanceof Error ? e.message.slice(0, 80) : "failed" });
		}
	}
	return out;
}


// ---- Phone/footer rows (moved from phi-anthropic/accounts-hub.ts, step 3 of docs/architecture-map.md) ----
const STALE_MS = 15 * 60_000; // Kaji's AccountRouting.staleAfterMs
const helm = () => process.env.PHI_HELM_SESSIONS ?? join(homedir(), ".helm", "sessions");
const readJsonFile = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } };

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

export function rows(now = Date.now()): AccountRow[] {
	const u = usage();
	const health = outcomes();
	const rows: AccountRow[] = inventory().filter(a => !a.disabled).map(a => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const x = u[a.id], cache = provider === "claude" ? readJsonFile(join(helm(), a.configDir ? `claude-limits-${a.id}-cache.json` : "claude-limits-cache.json")) : undefined;
		const b = binding(cache);
		const left = x?.left ?? b.left, isReady = ready(a);
		const state = !isReady ? "signedOut" : left === undefined ? "unknown" : !x?.checkedAt || now - x.checkedAt > STALE_MS ? "stale" : "ok";
		const last = health[a.id];
		return { id: a.id, label: a.label, provider, ...(left !== undefined ? { left } : {}), ...(x?.resetsAt ?? b.resetsAt ? { resetsAt: x?.resetsAt ?? b.resetsAt } : {}), ...(b.window ? { window: b.window } : {}), state,
			...(x?.checkedAt ? { observedAt: x.checkedAt } : {}),
			...(last ? { lastResponse: { status: last.status, reason: last.reason, at: last.at } } : {}),
			canSwitch: provider === "claude" && isReady };
	});
	return rows;
}
