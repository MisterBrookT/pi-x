/**
 * account: the accounts as data. It never picks one.
 *
 * Accounts are Claude Code and Codex logins on this Mac, one config dir each. brook 11-20: ~/.phi/config.json (hand-edited)
 * lists them under "accounts", each with the `email` its login must be signed in as (brook 12-06). There is no pin. Code-written
 * records are phi.db kv: "accounts-usage" (last usage reading per account), "accounts-health" (the last answer each gave),
 * "session-accounts" (the account each session last ran on). Which account a request uses is decided in one place,
 * route-decide.ts, from this data and the failure log.
 */

import crypto from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { quietly } from "../shared/host-services.ts";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { claudeUsageWindows, isStale, windows } from "@brooktang/kaji-quota";

export interface Account { id: string; label: string; email?: string; provider?: AccountEntry["provider"]; configDir?: string; dir?: string; disabled?: boolean }
export interface Usage { left?: number; resetsAt?: string; fiveHourLeft?: number; fiveHourResetsAt?: string; sevenDayLeft?: number; sevenDayResetsAt?: string; checkedAt?: number }

import { accountHost, kvGet, kvSet, kvUpdate, readAccounts, writeAccountList, type AccountEntry } from "./store.ts";
import { agyPlan, agyUsage } from "./agy.ts";
export type { AccountEntry };
import { loginOf } from "../phi-codex/codex-auth.ts";
const read = <T>(k: string, d: T): T => kvGet<T>(k, d);
const update = <T>(k: string, fn: (all: T) => T): T => kvUpdate<T>(k, {} as T, fn);

/** config.json `accounts` (absent = the default login, config-defaults.json). A bad file throws, naming the problem (brook 12-06). */
export const inventory = (): Account[] => readAccounts();
/** brook 12-19 (Pi startup 6.6 s): routing asks ready()/wrongLogin() per account many times per start, and each
 * .claude.json is ~100 KB (96 reads at one start). A login file is read and parsed once per version: the fields used here
 * are kept per path, keyed by mtime, size and inode (a stat is cheap); a changed file is read again. */
interface ClaudeFields { email?: string; oauth: boolean }
type Json = { oauthAccount?: { emailAddress?: unknown }; tokens?: { id_token?: unknown } } | null;
type IdClaims = { email?: unknown; "https://api.openai.com/auth"?: { chatgpt_plan_type?: unknown } } | undefined;
interface CodexFields { email?: string; plan?: string; accountId?: string }
const fileCache = new Map<string, { key: string; v: unknown }>();
function cachedFields<T>(path: string, pick: (j: Json) => T): T | undefined {
	let key: string;
	try { const st = statSync(path); key = `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { fileCache.delete(path); return undefined; }
	const hit = fileCache.get(path);
	if (hit?.key === key) return hit.v as T | undefined;
	let v: T | undefined;
	try { v = pick(JSON.parse(readFileSync(path, "utf8")) as Json); } catch { v = undefined; }
	fileCache.set(path, { key, v });
	return v;
}
const claudeFields = (configDir: string | undefined): ClaudeFields | undefined =>
	cachedFields(join(configDir ?? homedir(), ".claude.json"), (j): ClaudeFields => {
		const email = j?.oauthAccount?.emailAddress;
		return { oauth: !!j?.oauthAccount, ...(typeof email === "string" ? { email } : {}) };
	});
const codexFields = (dir: string | undefined): CodexFields | undefined =>
	cachedFields(join(dir ?? join(homedir(), ".codex"), "auth.json"), (j): CodexFields => {
		const tokens = j?.tokens, token = tokens?.id_token;
		let claims: IdClaims;
		try { claims = typeof token === "string" ? JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as IdClaims : undefined; } catch { claims = undefined; }
		const t = claims?.["https://api.openai.com/auth"]?.chatgpt_plan_type;
		let accountId: string | undefined;
		try { accountId = loginOf(tokens as Parameters<typeof loginOf>[0]).accountId; } catch { accountId = undefined; }
		return { ...(typeof claims?.email === "string" ? { email: claims.email } : {}), ...(typeof t === "string" ? { plan: codexPlan(t) } : {}), ...(accountId ? { accountId } : {}) };
	});
/** The email a login is signed in as, read from the login itself (never stored): Claude's .claude.json oauthAccount,
 * Codex's id token in auth.json. Undefined when it cannot be read. */
export function loginEmail(a: Account): string | undefined {
	return a.provider === "codex" ? codexFields(a.dir)?.email : claudeFields(a.configDir)?.email;
}
const FIVE_H = 5 * 3600_000, SEVEN_D = 7 * 86400_000;
/** brook 12-19: the plan of a login in plain words, read from the login itself (Claude's stored credential
 * subscriptionType/rateLimitTier, Codex's id token chatgpt_plan_type; the JWT payload only). Undefined when unreadable. */
export function planOf(a: Account): string | undefined {
	try {
		if (a.provider === "codex") return codexFields(a.dir)?.plan;
		return loginState(a).plan;
	} catch { return undefined; }
}
/** chatgpt_plan_type in plain words (self_serve_business_prolite -> Business). */
export function codexPlan(t: string): string {
	const s = t.toLowerCase();
	for (const [re, name] of [[/business/, "Business"], [/enterprise/, "Enterprise"], [/edu/, "Edu"], [/team/, "Team"], [/pro/, "Pro"], [/plus/, "Plus"], [/free/, "Free"]] as const) if (re.test(s)) return name;
	return t;
}
/** Claude's tier first (max_5x / max_20x), else its subscription type. */
export function claudePlan(sub?: string, tier?: string): string | undefined {
	const m = /max_(\d+)x/i.exec(tier ?? "");
	if (m) return `Max ${m[1]}x`;
	if (!sub) return undefined;
	return ({ pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise", free: "Free" } as Record<string, string>)[sub.toLowerCase()] ?? sub;
}
/** How old a reading is, short: "40m", "6h", "12d". */
export const ageText = (ms: number) => ms >= 86400_000 ? `${Math.floor(ms / 86400_000)}d` : ms >= 3600_000 ? `${Math.floor(ms / 3600_000)}h` : `${Math.max(0, Math.floor(ms / 60_000))}m`;
/** brook 12-19 (crew showed a 12-day-old "100%"): a reading counts only within its window (5h, 7d). The windows
 * still current, `left`/`resetsAt` from those only; `stale` with the age when none is. A reading with no window
 * named counts as a 5h one. */
export function currentUsage(u: Usage | undefined, now = Date.now()): { u: Usage; stale?: string } {
	if (!u?.checkedAt) return { u: u ?? {} };
	const age = now - u.checkedAt, fresh5 = age < FIVE_H;
	if (u.fiveHourLeft === undefined && u.sevenDayLeft === undefined) return fresh5 ? { u } : { u: { checkedAt: u.checkedAt }, stale: ageText(age) };
	const out: Usage = { checkedAt: u.checkedAt, ...windowIf(fresh5, u.fiveHourLeft, u.fiveHourResetsAt, "fiveHour"), ...windowIf(age < SEVEN_D, u.sevenDayLeft, u.sevenDayResetsAt, "sevenDay") };
	return withLeft(u, out, fresh5, ageText(age));
}
/** The tighter current window as `left`/`resetsAt`; stale when the 5h window is past or no window is current. */
function withLeft(u: Usage, out: Usage, fresh5: boolean, age: string): { u: Usage; stale?: string } {
	const best = tighter(out), has5 = u.fiveHourLeft !== undefined;
	if (!best) return { u: out, stale: age };
	out.left = u.left === 0 && (fresh5 || !has5) ? 0 : best[0];
	if (best[1]) out.resetsAt = best[1];
	return has5 && !fresh5 ? { u: out, stale: age } : { u: out };
}
function tighter(u: Usage): [number, string | undefined] | undefined {
	const ws = ([[u.fiveHourLeft, u.fiveHourResetsAt], [u.sevenDayLeft, u.sevenDayResetsAt]] as [number | undefined, string | undefined][]).filter(x => x[0] !== undefined) as [number, string | undefined][];
	return ws.length ? ws.reduce((x, y) => y[0] < x[0] ? y : x) : undefined;
}
function windowIf(keep: boolean, left: number | undefined, reset: string | undefined, k: "fiveHour" | "sevenDay"): Usage {
	return keep && left !== undefined ? { [`${k}Left`]: left, ...(reset ? { [`${k}ResetsAt`]: reset } : {}) } as Usage : {};
}
/** Unregister locally only: leaves provider login, Keychain, auth files and profile folders untouched. */
export function removeRegistration(id: string): boolean {
	const list = inventory(); if (!list.some(a => a.id === id)) return false;
	writeAccountList(list.filter(a => a.id !== id));
	return true;
}
/** Which login family a routing call is about. Claude is the default everywhere, so existing callers are unchanged. */
export type Provider = "claude" | "codex";
/** brook 12-19 (16:47 the ChatGPT desktop app signed in to ~/.codex as another account; ~/.codex was phi's apple): ~/.codex
 * is shared with the ChatGPT/Codex apps and the plain `codex` CLI, so no phi Codex account may live there. A Codex account
 * with no dir means ~/.codex too. */
export const sharedCodexDir = (a: { provider?: string; dir?: string }): boolean =>
	a.provider === "codex" && resolve(a.dir ?? join(homedir(), ".codex")) === resolve(homedir(), ".codex");
/** Where a Codex account signs in: its own dir, ~/.codex-<id> when its dir is the shared one. */
export const codexHome = (a: { id?: string; provider?: string; dir?: string }): string | undefined =>
	sharedCodexDir(a) ? join(homedir(), `.codex-${a.id ?? "phi"}`) : a.dir;
/** The ChatGPT account id a Codex dir holds, undefined when unreadable. */
function codexLoginId(a: Account): string | undefined {
	return a.dir ? codexFields(a.dir)?.accountId : undefined;
}
/** What is wrong with where a Codex account keeps its login: the shared ~/.codex, or the same login as another account. */
export function codexDirProblem(a: Account, list: Account[] = inventory()): string | undefined {
	if (a.provider !== "codex") return undefined;
	if (sharedCodexDir(a)) return `shared with the ChatGPT app; sign in again to ~/.codex-${a.id}`;
	const mine = codexLoginId(a);
	if (!mine) return undefined;
	const same = list.filter(x => x.provider === "codex" && !x.disabled && !sharedCodexDir(x) && codexLoginId(x) === mine).map(x => x.id);
	return same.length > 1 ? `${same.slice(0, -1).join(", ")} and ${same.at(-1)} hold the same login` : undefined;
}
/** brook 12-19: a Codex account in the shared ~/.codex moves to its own ~/.codex-<id> (empty, 0700) before it signs in; its
 * config entry is rewritten through writeAccounts. Nothing is copied: the new dir starts empty. */
export function ownCodexDir(a: Account): Account {
	if (!sharedCodexDir(a)) return a;
	const dir = codexHome(a)!;
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeAccountList(inventory().map(x => x.id === a.id ? { ...x, dir } : x) as AccountEntry[]);
	return { ...a, dir };
}
/** brook 12-19: each Codex account carries the email it must be signed in as; the first passed sign-in check records the login's. */
export function pinCodexEmail(id: string): void {
	const list = inventory(), a = list.find(x => x.id === id);
	if (!a || a.provider !== "codex" || a.email || sharedCodexDir(a)) return;
	const email = loginEmail(a);
	if (email) writeAccountList(list.map(x => x.id === id ? { ...x, email } : x) as AccountEntry[]);
}
/** Logins of one provider. Claude never sees a Codex entry and the reverse. */
export const accounts = (provider: Provider = "claude"): Account[] =>
	inventory().filter(a => provider === "claude" ? !a.provider || a.provider === "claude" : a.provider === provider);
/** kv session-accounts key: Claude keeps the bare session id (existing data), others are prefixed. */
const sessionKey = (p: Provider | "google", session: string) => p === "claude" ? session : `${p}:${session}`;

/** brook 12-06: a login signed in as another email than config.json says (re-logged into the wrong profile) is not
 * usable. undefined = fine (no email configured, or it matches); else the email it is signed in as ("" = unreadable). */
export function wrongLogin(a: Account): string | undefined {
	if (!a.email) return undefined;
	const got = loginEmail(a);
	return got?.toLowerCase() === a.email.toLowerCase() ? undefined : got ?? "";
}

export const usage = (): Record<string, Usage> => read("accounts-usage", {});
/** A usage reading. One process writes these: the always-running hub service (plugins/remote/hub/usage-poll.ts). */
export function recordUsage(id: string, u: Usage): void {
	const at = Date.now();
	update<Record<string, Usage & { coolUntil?: number }>>("accounts-usage", all => {
		for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k]; // pointers of older code
		const { coolUntil: _old, ...prev } = all[id] ?? {};
		all[id] = { ...prev, ...u, checkedAt: at };
		return all;
	});
	accountEvent(id, "usage", { left: u.left ?? null, resetsAt: u.resetsAt ?? null, checkedAt: at });
}
/** Drop the reading of an account that was removed. */
export function forgetUsage(id: string): void {
	update<Record<string, unknown>>("accounts-usage", all => { delete all[id]; for (const k of Object.keys(all)) if (k.startsWith("_active")) delete all[k]; return all; });
}
/** Mirror into the one event log (state/, kind=account). Never under a test without its own STATE_EVENTS root. */
function accountEvent(id: string, event: "usage", fields: Record<string, unknown>) {
	if (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS) return;
	try { accountHost().state?.emit("account", id.replace(/[\/\\]/g, "_") || "unknown", event, { source: "accountkit", fields }); } catch { /* the usage file is the record */ }
}

/** A profile is ready once its Claude Code login exists (own always is). Claude Code writes .claude.json on first
 * launch, before any login, so the file alone is not a login: it must carry oauthAccount (brook 11-04: a never-logged-in
 * profile listed as ready cost an hour). A login whose stored credential has ended is signed out (brook 11-27). */
export function ready(a: Account): boolean {
	if (a.disabled) return false;
	if (a.provider === "codex") return !!a.dir && !sharedCodexDir(a) && existsSync(join(a.dir, "auth.json"));
	if (loginState(a).ended) return false;
	if (!a.configDir) return true;
	if (existsSync(join(a.configDir, ".credentials.json"))) return true;
	return !!claudeFields(a.configDir)?.oauth;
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
/** `unknown`: the keychain did not answer (a timeout or an error), so nothing is said about the login. */
export interface LoginState { ended: boolean; unknown?: boolean; loginEndsAt?: number; expires?: number; plan?: string }
const loginCache = new Map<string, { at: number; state: LoginState }>();
/** Whether a Claude login has ended, and when it will (refreshTokenExpiresAt). Cached 30 s: routing asks per request. */
export function loginState(a: Account, now = Date.now()): LoginState {
	if (a.provider === "codex") return { ended: false };
	const key = a.configDir ? resolve(a.configDir) : "";
	const hit = loginCache.get(key);
	if (hit && now - hit.at < 30_000) return hit.state;
	const state = rawLoginState(storedClaudeCredential(a), now);
	loginCache.set(key, { at: now, state });
	return state;
}
function rawLoginState(raw: string | undefined, now: number): LoginState {
	if (raw === undefined) return { ended: false };
	let o: any; try { o = raw.trim() ? JSON.parse(raw)?.claudeAiOauth ?? null : null; } catch { o = null; }
	// null: no OAuth login in it (blank, unparsable, other keys): no verdict here, the profile files decide.
	return o === null ? { ended: false } : credentialState(o, now);
}
const NO_ITEM = 44; // `security`: the item is not in the keychain
/** Read every Claude login that is only in the keychain at once, for loginState to use (scripts/accounts.mjs: one short process).
 * A read that fails or takes over 3 s is `unknown`. The credential and the error stay here: neither is passed on. */
export async function preloadLoginStates(): Promise<void> {
	if (process.platform !== "darwin") return;
	const list = accounts("claude").filter(a => !a.disabled && !existsSync(join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json")));
	await Promise.all(list.map(a => new Promise<void>(done => {
		execFile("security", ["find-generic-password", "-s", claudeKeychainService(a.configDir), "-w"], { encoding: "utf8", timeout: 3000, killSignal: "SIGKILL" }, quietly((e: (Error & { code?: unknown }) | null, out: string) => { try {
			const now = Date.now(), state: LoginState = !e ? rawLoginState(out, now) : e.code === NO_ITEM ? { ended: false } : { ended: false, unknown: true };
			loginCache.set(a.configDir ? resolve(a.configDir) : "", { at: now, state });
		} finally { done(); } }));
	})));
}
function credentialState(o: { expiresAt?: number; subscriptionType?: string; rateLimitTier?: string; refreshTokenExpiresAt?: number; loginEnded?: boolean; accessToken?: string; refreshToken?: string } | undefined, now: number): LoginState {
	const p = o ? claudePlan(o.subscriptionType, o.rateLimitTier) : undefined, end = o?.refreshTokenExpiresAt;
	return { ended: loginEnded(o, now), ...(typeof end === "number" && end > 0 ? { loginEndsAt: end } : {}), ...(typeof o?.expiresAt === "number" ? { expires: o.expiresAt } : {}), ...(p ? { plan: p } : {}) };
}
/** Forget cached login states (after a refresh wrote a new credential). */
export const forgetLoginStates = () => loginCache.clear();

/** Disabled/unready profiles and a recent OAuth organization denial are not usable logins. */
export function routable(a: Account, now = Date.now()): boolean {
	const health = outcomes()[a.id];
	if (loginRefused(a, health)) return false;
	return ready(a) && wrongLogin(a) === undefined && !(health?.reason === "oauth_org_denied" && Number.isFinite(health.at) && now < health.at + 6 * 3600_000);
}

/** A record, not a choice (brook 11-09): `active` = the account a session's last request actually ran on.
 * A legacy `pin` field is ignored and dropped on the next write. phi.db kv "session-accounts" */
export interface SessionAccount { active?: string; at?: number }
export const sessionAccounts = (): Record<string, SessionAccount> => read("session-accounts", {});
export function recordAccountUsed(session: string, id: string, provider: Provider | "google" = "claude"): void {
	const k = sessionKey(provider, session);
	update<Record<string, SessionAccount & { pin?: string }>>("session-accounts", all => {
		const { pin: _legacy, ...prev } = all[k] ?? {};
		all[k] = { ...prev, active: id, at: Date.now() };
		// Keep the file small: newest 300 sessions.
		return Object.fromEntries(Object.entries(all).sort((x, y) => (y[1].at ?? 0) - (x[1].at ?? 0)).slice(0, 300));
	});
	accountHost().state?.mirror("session", session, "account", { provider, active: id }, "accountkit");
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
	const mtime = loginMtime(a);
	update<Record<string, AccountOutcome>>("accounts-health", all => { all[a.id] = { status: 401, reason: "dead", at: Date.now(), loginMtime: mtime }; return all; });
}
/** Its login was refused and its login file has not changed since. */
export const loginRefused = (a: Account, last: AccountOutcome | undefined = outcomes()[a.id]): boolean => last?.reason === "dead" && last.loginMtime === loginMtime(a);
/** Clears the dead mark after the account answered; true when it was dead. */
export function markAlive(id: string): boolean {
	if (outcomes()[id]?.reason !== "dead") return false; // nothing to clear: no write on every answer
	let was = false;
	update<Record<string, AccountOutcome>>("accounts-health", all => {
		was = all[id]?.reason === "dead";
		if (was) all[id] = { status: 200, reason: "ok", at: Date.now() };
		return all;
	});
	return was;
}
/** Last response per account, metadata only. No response bodies or credential material. */
export const outcomes = (): Record<string, AccountOutcome> => read("accounts-health", {});
/** Note the last answer an account gave. Data only: routable() reads the organization denial from it. */
export function noteOutcome(id: string, status: number, reason: AccountOutcome["reason"], requestId?: string | null): void {
	const entry: AccountOutcome = { status, reason, at: Date.now(), ...(requestId && /^[A-Za-z0-9_-]{1,200}$/.test(requestId) ? { requestId } : {}) };
	update<Record<string, AccountOutcome>>("accounts-health", all => { all[id] = entry; return all; });
	accountHost().state?.mirror("account", id, "outcome", { status, reason, requestId: entry.requestId ?? null }, "accountkit");
}
/** Kaji's windows (@brooktang/kaji-quota) as a usage reading: % left of each window and of the tighter one. */
function asUsage(w: ReturnType<typeof windows>): Usage {
	return { left: w.left, resetsAt: w.resetsAt, ...(w.fiveHourLeft !== undefined ? { fiveHourLeft: w.fiveHourLeft } : {}), ...(w.fiveHourResetsAt ? { fiveHourResetsAt: w.fiveHourResetsAt } : {}),
		...(w.weeklyLeft !== undefined ? { sevenDayLeft: w.weeklyLeft } : {}), ...(w.weeklyResetsAt ? { sevenDayResetsAt: w.weeklyResetsAt } : {}) };
}
/** % left from Anthropic's /api/oauth/usage: the tighter of the 5-hour and weekly windows (Kaji's rule). */
export const leftFromUsage = (d: unknown): Usage => asUsage(claudeUsageWindows(d));

/** % left from ChatGPT's backend-api/wham/usage (primary = 5-hour, secondary = weekly), by Kaji's rule; 0 once a limit is reached. */
export function leftFromCodexUsage(d: { rate_limit?: { limit_reached?: boolean; primary_window?: { used_percent?: number; reset_at?: number } | null; secondary_window?: { used_percent?: number; reset_at?: number } | null } | null }): Usage {
	const rl = d?.rate_limit, l: Record<string, unknown> = {};
	for (const [w, k] of [[rl?.primary_window, "five_hour"], [rl?.secondary_window, "seven_day"]] as const)
		if (w && typeof w.used_percent === "number") { l[`${k}_used_percent`] = w.used_percent; if (typeof w.reset_at === "number") l[`${k}_resets_at`] = w.reset_at; }
	const u = asUsage(windows(l));
	if (rl?.limit_reached) u.left = 0;
	return u;
}

/** Stored Claude Code OAuth token of a profile, read-only: <configDir>/.credentials.json, else the macOS keychain
 * item Claude Code uses. Never renews (no claude run); the value never leaves the caller. */
/** The stored Claude login's access-token end (epoch ms), 0 when none; read-only, never the token. */
export function storedClaudeExpiry(a: Account): number {
	try { const e = JSON.parse(storedClaudeCredential(a) ?? "")?.claudeAiOauth?.expiresAt; return typeof e === "number" ? e : 0; } catch { return 0; }
}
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
export async function refreshUsage(options: { token?: (a: Account) => Promise<string>; fetch?: typeof fetch; signal?: AbortSignal; minAgeMs?: number; url?: string; only?: string[] } = {}): Promise<UsageResult[]> {
	const minAge = options.minAgeMs ?? 4 * 60_000, get = options.fetch ?? fetch;
	const url = options.url ?? process.env.PHI_ACCOUNTKIT_USAGE_URL ?? "https://api.anthropic.com/api/oauth/usage";
	const token = options.token ?? (async (a: Account) => { const t = await storedClaudeToken(a); if (t.expires <= Date.now()) throw new Error("login expired"); return t.value; });
	const out: UsageResult[] = [];
	// `only`: the sign-in check reads the accounts named, routable or not (a fresh login may still carry an old mark).
	for (const a of accounts("claude").filter(a => options.only ? options.only.includes(a.id) : routable(a))) {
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


// ---- Phone/footer rows (moved from account/hub.ts, step 3 of docs/architecture-map.md) ----
/** Safe shell word: plain when it can be, else single-quoted. */
export const shellWord = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
/** The official login command of an account (brook 12-18: one sign-in path; the /account table and the page button share it). */
export function loginCommand(a: { id?: string; provider?: string; configDir?: string; dir?: string }): string {
	if (a.provider === "google") return `${shellWord(agyBinary() ?? AGY_HOMEBREW)} login`;
	if (a.provider === "codex") { const dir = codexHome(a); return `${dir ? `CODEX_HOME=${shellWord(dir)} ` : ""}codex login`; }
	return `${a.configDir ? `CLAUDE_CONFIG_DIR=${shellWord(a.configDir)} ` : ""}claude auth login`;
}
/** The tmux session a sign-in runs in, on the hub's server (tmux forbids "." and ":" in names). */
export const signinSession = (id: string) => `signin-${id.replace(/[.:]/g, "_")}`;
/** The login in a form that also works from the phone (brook 12-19): Codex's device code (a URL and a one-time code), agy's
 * no-browser (a URL, then a pasted code). Claude's own login already prints a URL and takes a pasted code. */
export const deviceLoginCommand = (a: { id?: string; provider?: string; configDir?: string; dir?: string }) =>
	a.provider === "codex" ? `${loginCommand(a)} --device-auth` : a.provider === "google" ? `${loginCommand(a)} --no-browser` : loginCommand(a);
/** What runs in that session: the login, then a pause so its last words stay readable. */
/** brook 12-19 (signin-apple and signin-crew stayed open after the login): the session ends with the login. On success it
 * closes after 2 s; on failure it shows the exit code and stays 60 s so the error can be read. */
export const signinScript = (a: { id?: string; provider?: string; configDir?: string; dir?: string; email?: string }) =>
	`${deviceLoginCommand(a)}; rc=$?;${pinCheck(a)} echo; if [ $rc -eq 0 ]; then echo Done. This tab can close.; sleep 2; else echo "Sign-in failed (exit $rc). Done. This tab can close."; sleep 60; fi`;
/** brook 12-19: a Codex login made as another email than the account's pin fails like a failed login (exit 3, 60 s). */
function pinCheck(a: { id?: string; provider?: string; dir?: string; email?: string }): string {
	const dir = codexHome(a);
	if (a.provider !== "codex" || !a.email || !dir) return "";
	const js = `const [d,w]=process.argv.slice(1);let g;try{const t=JSON.parse(require("fs").readFileSync(d+"/auth.json","utf8")).tokens.id_token;g=JSON.parse(Buffer.from(t.split(".")[1],"base64url")).email}catch{}if(String(g).toLowerCase()!==w.toLowerCase()){console.log("signed in as "+(g||"an unreadable account")+", expected "+w);process.exit(3)}`;
	return ` if [ $rc -eq 0 ]; then ${shellWord(process.execPath)} -e ${shellQuote(js)} ${shellWord(dir)} ${shellWord(a.email)} || rc=3; fi;`;
}
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** The row's Sign in line. Under Phi: the host's (ask the hub to create the login in its tmux, then attach; brook 12-19, phi#87).
 * Plain Pi: the official login command itself, to run in a terminal. */
export function signInCommand(a: { id: string }): string {
	const host = accountHost().signIn;
	if (host) return host(a.id);
	const entry = a.id === "google-agy" ? { id: a.id, provider: "google" } : inventory().find(x => x.id === a.id);
	return loginCommand(entry ?? a);
}
/** Where Homebrew puts agy (brook 12-18: `brew install --cask antigravity-cli`; Homebrew owns its updates). */
const AGY_HOMEBREW = "/opt/homebrew/bin/agy";
/** brook 12-19 (one path): the agy the login, the check and the README use: `agy` on PATH, else Homebrew's. pi-agy-acp finds
 * the same one (it tries ~/.local/bin/agy, absent here, then PATH; Pi, the hub and phi-hub's tmux all have /opt/homebrew/bin).
 * PHI_AGY overrides it (tests; empty = no Google row). Undefined = agy is not installed: no Google row. */
export function agyBinary(): string | undefined {
	const env = process.env.PHI_AGY;
	if (env !== undefined) return env && existsSync(env) ? env : undefined;
	const onPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(d => join(d, "agy")).find(p => existsSync(p));
	return onPath ?? (existsSync(AGY_HOMEBREW) ? AGY_HOMEBREW : undefined);
}
/** brook 12-19: the Google row: signed in or not, its plan and its last Gemini reading (only windows still current). It reads
 * the saved login answer and never starts agy: the hub job refreshes it (hub.ts startLoginChecks). None saved yet: unknown. */
function googleAccountRow(now: number): AccountRow {
	const saved = agySaved(), ok = !!saved, p = agyPlan(), cur = currentUsage(agyUsage(), now), x = cur.u;
	return { id: "google-agy", label: "Google (Antigravity)", provider: "google", state: saved === undefined ? "unknown" : ok ? "ok" : "signedOut", ...(p ? { plan: p } : {}),
		...(ok && x.left !== undefined ? { left: x.left } : {}), ...(ok && x.resetsAt ? { resetsAt: x.resetsAt } : {}), ...(ok && x.checkedAt ? { observedAt: x.checkedAt } : {}),
		...(ok && cur.stale && x.left === undefined ? { stale: true, staleAge: cur.stale } : {}), ...(saved === undefined || ok ? {} : { signIn: signInCommand({ id: "google-agy" }) }) };
}
/**
 * brook 12-21 (one source of truth): signed in = `agy login --status` exits 0 (agy keeps its login where it likes; the old
 * token file check said "signed out" on a signed-in Mac). The answer is shared in phi.db kv `agy-login`, so the account row,
 * the usage poll and routing read the same one. Under a minute old: used as is. Older: used as is while one background call
 * renews it. None yet: one call now (3 s timeout).
 */
const AGY_LOGIN = "agy-login", AGY_LOGIN_FRESH_MS = 60_000;
type AgyLogin = { ok: boolean; checkedAt: number };
let agyAsking = false;
/** @public for tests and the sign-in check: store what `agy login --status` said. */
export const noteAgyLogin = (ok: boolean) => kvSet(AGY_LOGIN, { ok, checkedAt: Date.now() } satisfies AgyLogin);
/** The saved answer, without starting agy; undefined when none is saved yet. */
export const agySaved = (): boolean | undefined => kvGet<AgyLogin | undefined>(AGY_LOGIN, undefined)?.ok;
export function agySignedIn(now = Date.now()): boolean {
	const bin = agyBinary();
	if (!bin) return false;
	const last = kvGet<AgyLogin | undefined>(AGY_LOGIN, undefined);
	if (!last) {
		let ok = true;
		try { execFileSync(bin, ["login", "--status"], { timeout: 3000, stdio: "ignore" }); } catch (e) { ok = false; if ((e as { signal?: unknown }).signal) return false; } // a timeout is not stored
		noteAgyLogin(ok);
		return ok;
	}
	if (now - last.checkedAt >= AGY_LOGIN_FRESH_MS) refreshAgyLogin();
	return last.ok;
}
/** Ask agy in the background and save the answer. One call at a time; nothing when agy is not installed. */
export function refreshAgyLogin(): void {
	const bin = agyBinary();
	if (!bin || agyAsking) return;
	agyAsking = true;
	execFile(bin, ["login", "--status"], { timeout: 20_000 }, quietly((e: (Error & { code?: unknown; killed?: boolean }) | null) => {
		agyAsking = false;
		if (!e?.killed) noteAgyLogin(!e); // a timeout says nothing about the login
	}));
}

const helm = () => process.env.PHI_HELM_SESSIONS ?? join(homedir(), ".helm", "sessions");
const readJsonFile = (p: string): any => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } };

export interface AccountRow { id: string; label: string; provider: "claude" | "codex" | "google"; signIn?: string; problem?: string; check?: { ok: boolean; at: number; reason?: string }; left?: number; resetsAt?: string; window?: "5h" | "week"; state: "ok" | "signedOut" | "unknown" | "stale"; plan?: string; stale?: boolean; staleAge?: string; resting?: boolean; observedAt?: number; lastResponse?: { status: number; reason: string; at: number }; retryAt?: number; retryEligible?: boolean }

/** The reading a row may show (only windows still current), and its plan and stale marks. */
function rowReading(a: Account, u: Usage | undefined, now: number): { x: Usage; allOld: boolean; extra: Pick<AccountRow, "plan" | "stale" | "staleAge"> } {
	const cur = currentUsage(u, now), allOld = !!cur.stale && cur.u.left === undefined, p = planOf(a);
	return { x: cur.u, allOld, extra: { ...(p ? { plan: p } : {}), ...(allOld ? { stale: true, staleAge: cur.stale } : {}) } };
}
export function rows(now = Date.now()): AccountRow[] {
	const u = usage();
	const health = outcomes();
	const rows: AccountRow[] = inventory().filter(a => !a.disabled).map(a => {
		const provider = a.provider === "codex" ? "codex" : "claude";
		const { x, allOld, extra } = rowReading(a, u[a.id], now), cache = provider === "claude" ? readJsonFile(join(helm(), a.configDir ? `claude-limits-${a.id}-cache.json` : "claude-limits-cache.json")) : undefined;
		const b = allOld ? {} as ReturnType<typeof windows> : windows(cache);
		const left = x?.left ?? b.left, isReady = ready(a);
		const login: LoginState = provider === "claude" ? loginState(a, now) : { ended: false };
		const state = login.unknown ? "unknown" : !isReady ? "signedOut" : left === undefined ? "unknown" : !x?.checkedAt || isStale(x.checkedAt, now) ? "stale" : "ok";
		const last = health[a.id], wrong = wrongLogin(a);
		const where = codexDirProblem(a), needs = state === "signedOut" || wrong !== undefined || !!where;
		// brook 12-19: say why a login is out, with its date when the credential has one.
		const problem = login.ended ? `login ended${login.loginEndsAt ? ` ${new Date(login.loginEndsAt).toISOString().slice(0, 10)}` : ""}` : [wrong !== undefined ? `signed in as ${wrong || "an unreadable account"}, expected ${a.email}` : "", where ?? ""].filter(Boolean).join("; ") || undefined;
		return { id: a.id, label: a.label, provider, ...extra, ...(needs ? { signIn: signInCommand(a) } : {}), ...(problem ? { problem } : {}), ...(left !== undefined ? { left } : {}), ...(x?.resetsAt ?? b.resetsAt ? { resetsAt: x?.resetsAt ?? b.resetsAt } : {}), ...(b.binding ? { window: b.binding } : {}), state,
			...(x?.checkedAt ? { observedAt: x.checkedAt } : {}),
			...(last ? { lastResponse: { status: last.status, reason: last.reason, at: last.at } } : {}) };
	});
	if (agyBinary()) rows.push(googleAccountRow(now));
	return rows;
}
