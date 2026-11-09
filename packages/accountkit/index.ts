import { emit as emitState, mirror, read as readEvents } from "../../state/index.ts";
/**
 * accountkit: several Claude accounts, one active per request.
 *
 * Accounts are Claude Code logins on this Mac, one config dir each (like cc-switch profiles):
 * "mbench" (~/.claude-mbench) and "own" (Claude Code's default). More in ~/.pix/accounts.json. Choice (~/.pix/claude-route): an account id pins it; "auto" picks the
 * account in the highest band of % left (band width knob "band", default 25; unknown % = lowest band) that is not
 * cooling down after a quota/429; unknown % counts as usable. Usage is cached in ~/.pix/accounts-usage.json
 * so every session and the footer read the same numbers.
 */

import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export interface Account { id: string; label: string; provider?: string; configDir?: string; dir?: string; disabled?: boolean; disabledReason?: string; disabledAt?: number }
export interface Usage { left?: number; resetsAt?: string; fiveHourResetsAt?: string; sevenDayResetsAt?: string; coolUntil?: number; checkedAt?: number }

const dir = () => process.env.PIX_HOME ?? join(homedir(), ".pix");
const read = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(join(dir(), f), "utf8")); } catch { return d; } };
// A unique temporary file avoids concurrent Pi processes overwriting each other's pending rename.
const atomicWrite = (f: string, content: string) => {
	mkdirSync(dir(), { recursive: true });
	const p = join(dir(), f), tmp = `${p}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try { writeFileSync(tmp, content, { mode: 0o600, flag: "wx" }); renameSync(tmp, p); }
	finally { try { unlinkSync(tmp); } catch { /* renamed or never created */ } }
};
const write = (f: string, v: unknown) => atomicWrite(f, JSON.stringify(v, null, 2));

const DEFAULTS: Account[] = [
	{ id: "mbench", label: "mbench", configDir: join(homedir(), ".claude-mbench") },
	{ id: "own", label: "brook" },
];
export const inventory = (): Account[] => read<{ accounts?: Account[] }>("accounts.json", {}).accounts ?? DEFAULTS;
/** Unregister locally only: leaves provider login, Keychain, auth files and profile folders untouched. */
export function removeRegistration(id: string): boolean {
	const config = read<{ accounts?: Account[]; [key: string]: unknown }>("accounts.json", {});
	const list = inventory(); if (!list.some(a => a.id === id)) return false;
	write("accounts.json", { ...config, accounts: list.filter(a => a.id !== id) });
	return true;
}
/** Which login family a routing call is about. Claude is the default everywhere, so existing callers are unchanged. */
export type Provider = "claude" | "codex";
/** Logins of one provider. Claude never sees a Codex entry and the reverse. */
export const accounts = (provider: Provider = "claude"): Account[] =>
	inventory().filter(a => provider === "claude" ? !a.provider || a.provider === "claude" : a.provider === provider);
const routeFile = (p: Provider) => p === "claude" ? "claude-route" : `${p}-route`;
const routeEnv = (p: Provider) => p === "claude" ? process.env.PIX_CLAUDE_ROUTE : process.env.PIX_CODEX_ROUTE;
const activeKey = (p: Provider) => p === "claude" ? "_active" : `_active_${p}`;
/** session-accounts.json key: Claude keeps the bare session id (existing data), others are prefixed. */
const sessionKey = (p: Provider, session: string) => p === "claude" ? session : `${p}:${session}`;
const isProviderKey = (p: Provider, key: string) => p === "claude" ? !/^[a-z]+:/.test(key) : key.startsWith(`${p}:`);
export const bandWidth = (): number => Number(process.env.PIX_ACCOUNT_BAND ?? read<{ band?: number }>("accounts.json", {}).band ?? 25);
const band = (left?: number) => left === undefined ? -1 : Math.floor(left / bandWidth());

export function choice(provider: Provider = "claude"): string {
	const v = (routeEnv(provider) ?? (() => { try { return readFileSync(join(dir(), routeFile(provider)), "utf8"); } catch { return ""; } })()).trim();
	return accounts(provider).some(a => a.id === v) ? v : "auto";
}
export function setChoice(v: string, provider: Provider = "claude"): void { atomicWrite(routeFile(provider), v + "\n"); }

export const usage = (): Record<string, Usage> & { _active?: { id: string } } => read("accounts-usage.json", {});
const activeOf = (p: Provider): string | undefined => ((usage() as Record<string, unknown>)[activeKey(p)] as { id?: string } | undefined)?.id;
export function recordUsage(id: string, u: Usage): void { const at = Date.now(), all = usage(); all[id] = { ...all[id], ...u, checkedAt: at }; write("accounts-usage.json", all); accountEvent(id, "usage", { left: u.left ?? null, resetsAt: u.resetsAt ?? null, checkedAt: at }); }
/** Mirror into the one event log (statekit kind=account). Never under a test without its own STATE_EVENTS root. */
function accountEvent(id: string, event: "usage" | "limited", fields: Record<string, unknown>) {
	if (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS) return;
	try { emitState("account", id.replace(/[\/\\]/g, "_") || "unknown", event, { source: "accountkit", fields }); } catch { /* the usage file is the record */ }
}

/** A profile is ready once its Claude Code login exists (own always is). Claude Code writes .claude.json on first
 * launch, before any login, so the file alone is not a login: it must carry oauthAccount (brook 11-04: a never-logged-in
 * profile listed as ready cost an hour). */
export function ready(a: Account): boolean {
	if (a.disabled) return false;
	if (a.provider === "codex") return !!a.dir && existsSync(join(a.dir, "auth.json"));
	if (!a.configDir) return true;
	if (existsSync(join(a.configDir, ".credentials.json"))) return true;
	try { return !!JSON.parse(readFileSync(join(a.configDir, ".claude.json"), "utf8"))?.oauthAccount; } catch { return false; }
}

/** Disabled/unready profiles and a recent OAuth organization denial are not usable logins. */
export function routable(a: Account, now = Date.now()): boolean {
	const health = outcomes()[a.id];
	return ready(a) && !(health?.reason === "oauth_org_denied" && Number.isFinite(health.at) && now < health.at + 6 * 3600_000);
}

function pruneSkippedPointers(eligible: Set<string>, provider: Provider): void {
	const u = usage() as Record<string, unknown>, key = activeKey(provider), active = u[key] as { id: string } | undefined;
	if (active && !eligible.has(active.id)) { delete u[key]; write("accounts-usage.json", u); }
	const sessions = sessionAccounts();
	let changed = false;
	for (const [k, entry] of Object.entries(sessions)) {
		if (!isProviderKey(provider, k)) continue;
		for (const key of ["pin", "active"] as const) {
			const id = entry[key];
			if (id && !eligible.has(id)) { delete entry[key]; changed = true; }
		}
	}
	if (changed) write("session-accounts.json", sessions);
}

const resting = (a: Account, now: number) => { const u = usage()[a.id]; return !!(u?.coolUntil && now < u.coolUntil); };

/**
 * Accounts to try for one request, best first. A pinned account is tried alone.
 * Band rule (auto): keep the current account unless another ready, not-resting one is in a strictly
 * higher band of % left; ties stay. Resting (after quota/429) accounts go last.
 */
export function plan(now = Date.now(), session?: string, provider: Provider = "claude"): Account[] {
	const all = accounts(provider).filter(a => routable(a, now)), c = choice(provider);
	// Session pins and the shared/auto pointers name only usable accounts: cooled ones are dropped too, so a pin to an
	// exhausted account does not outlive its cooldown as a stale preference (brook 11-04).
	pruneSkippedPointers(new Set(all.filter(a => !resting(a, now)).map(a => a.id)), provider);
	const key = session === undefined ? undefined : sessionKey(provider, session);
	if (c !== "auto") return all.filter(a => a.id === c);
	const u = usage(), b = (a: Account) => band(u[a.id]?.left);
	// Global route (brook 11-09): $PIX_HOME/route.json names the one Claude account every session uses while it has quota.
	const routed = provider === "claude" ? read<{ account?: string | null }>("route.json", {}).account : undefined;
	const lead = routed ? all.find(a => a.id === routed && !resting(a, now) && u[a.id]?.left !== 0) : undefined;
	if (lead) { const rest = all.filter(a => a !== lead && !resting(a, now)); return [lead, ...rest, ...all.filter(a => a !== lead && resting(a, now))]; }
	// Optional global sticky Claude policy: one account until a known window is exhausted or a real limit cools it.
	if (provider === "claude" && read<{ routing?: string }>("accounts.json", {}).routing === "sticky") {
		const eligible = all.filter(a => !resting(a, now) && u[a.id]?.left !== 0);
		const active = eligible.find(a => a.id === activeOf(provider)) ?? eligible[0];
		if (active) { recordActive(active.id, provider); if (session) setSessionAccount(session, { active: active.id, pin: undefined }, provider); }
		return active ? [active, ...eligible.filter(a => a !== active)] : [];
	}
	const awake = all.filter(a => !resting(a, now)), tired = all.filter(a => resting(a, now));
	// A session brook moved to an account runs there first (others stay as quota fallback).
	const mine = key ? sessionAccounts()[key] : undefined;
	const pinned = mine?.pin ? awake.find(a => a.id === mine.pin) : undefined;
	if (pinned) return [pinned, ...awake.filter(a => a !== pinned).sort((x, y) => b(y) - b(x)), ...tired];
	// Auto, per session: a new session starts on the account with the most % left, then keeps it (warm cache)
	// unless another is in a strictly higher band. Without a session id: the shared current account, as before.
	const current = session ? mine?.active : activeOf(provider);
	let pick = current ? awake.find(a => a.id === current) : session ? [...awake].sort((x, y) => (u[y.id]?.left ?? -1) - (u[x.id]?.left ?? -1))[0] : undefined;
	pick ??= awake[0];
	for (const a of awake) if (pick && b(a) > b(pick)) pick = a;
	if (pick && pick.id !== current) key ? setSessionAccount(session!, { active: pick.id }, provider) : recordActive(pick.id, provider);
	const rest = awake.filter(a => a !== pick).sort((x, y) => b(y) - b(x));
	return [...(pick ? [pick] : []), ...rest, ...tired];
}

/** Per-session account: pin = brook moved this session there; active = what auto picked for it. ~/.pix/session-accounts.json */
export interface SessionAccount { pin?: string; active?: string; at?: number }
export const sessionAccounts = (): Record<string, SessionAccount> => read("session-accounts.json", {});
export function setSessionAccount(session: string, v: SessionAccount, provider: Provider = "claude"): void {
	const k = sessionKey(provider, session), all = sessionAccounts(), cur = { ...all[k], ...v, at: Date.now() };
	if (!cur.pin) delete cur.pin;
	all[k] = cur;
	// Keep the file small: newest 300 sessions.
	const keep = Object.entries(all).sort((x, y) => (y[1].at ?? 0) - (x[1].at ?? 0)).slice(0, 300);
	write("session-accounts.json", Object.fromEntries(keep));
	mirror("session", session, "account", { provider, pin: cur.pin ?? null, active: cur.active ?? null }, "accountkit");
}
/** The account a session's next request goes to (its pin, else auto's pick), without changing anything. */
export function sessionAccount(session: string, now = Date.now(), provider: Provider = "claude"): { id?: string; pinned: boolean } {
	const c = choice(provider);
	const available = accounts(provider).filter(a => routable(a, now)), awake = available.filter(a => !resting(a, now));
	if (c !== "auto") return { id: available.some(a => a.id === c) ? c : undefined, pinned: true };
	const eligible = (id?: string) => awake.some(a => a.id === id);
	const m = sessionAccounts()[sessionKey(provider, session)];
	if (m?.pin && eligible(m.pin)) return { id: m.pin, pinned: true };
	const id = eligible(m?.active) ? m?.active : activeOf(provider);
	return { id: eligible(id) ? id : undefined, pinned: false };
}

/** Make an account the current one in auto mode (it stays until another is in a strictly higher band). */
export function setActive(id: string, provider: Provider = "claude"): void { recordActive(id, provider); }
function recordActive(id: string, provider: Provider = "claude"): void { const all = usage(); (all as Record<string, unknown>)[activeKey(provider)] = { id }; write("accounts-usage.json", all); }

/** Quota / rate-limit answers another account can fix. Not overload (529), not fast-mode rejections. */
export function isQuota(status: number, body: string): boolean {
	if (status === 429) return !/fast mode/i.test(body);
	return (status === 400 || status === 403) && /usage limit|quota|rate.?limit|credit balance/i.test(body);
}

/** An organization can reject OAuth while another logged-in account remains usable.
 * Deliberately separate from quota: unrelated permission 403s must not rotate. */
export function isOAuthOrganizationDenied(status: number, body: string): boolean {
	if (status !== 403) return false;
	try {
		const e = JSON.parse(body);
		return e?.error?.details?.error_code === "oauth_not_allowed_for_organization"
			|| e?.details?.error_code === "oauth_not_allowed_for_organization"
			|| (e?.error?.type === "permission_error" && e.error.message === "OAuth authentication is currently not allowed for this organization.");
	} catch { return false; }
}

export interface AccountOutcome { status: number; reason: "ok" | "quota" | "oauth_org_denied" | "unauthorized" | "other"; requestId?: string; at: number }
/** Last response per account, metadata only. No response bodies or credential material. */
export const outcomes = (): Record<string, AccountOutcome> => read("accounts-health.json", {});
function recordOutcome(id: string, response: Response, reason: AccountOutcome["reason"]): void {
	const requestId = response.headers.get("request-id") ?? response.headers.get("x-request-id");
	const all = outcomes();
	all[id] = { status: response.status, reason, at: Date.now(), ...(requestId && /^[A-Za-z0-9_-]{1,200}$/.test(requestId) ? { requestId } : {}) };
	write("accounts-health.json", all);
	mirror("account", id, "outcome", { status: all[id]!.status, reason, requestId: all[id]!.requestId ?? null }, "accountkit");
}

/** Kaji (Swift) writes accounts-usage.json directly. Mirror any reading newer than the last one in the log, once
 * (idempotent by checkedAt), so the log has every reading whoever wrote it. Returns the ids mirrored. */
export function mirrorUsageFile(): string[] {
	const out: string[] = [];
	for (const [id, u] of Object.entries(usage())) {
		if (id.startsWith("_") || typeof (u as Usage)?.checkedAt !== "number") continue;
		const at = (u as Usage).checkedAt!, seen = readEvents("account", id.replace(/[\/\\]/g, "_")).some(e => e.event === "usage" && (e.checkedAt === at || (e.checkedAt == null && Math.abs(e.ts * 1000 - at) < 5000)));
		if (seen) continue;
		mirror("account", id, "usage", { left: (u as Usage).left ?? null, resetsAt: (u as Usage).resetsAt ?? null, checkedAt: at, via: "file" }, "accountkit");
		out.push(id);
	}
	return out;
}

/** Run the existing account order once, never retrying a denied account within this pass.
 * HTTP and credentials remain the caller's adapters. Organization denial is auth, not quota. */
export async function attemptAccounts(order: Account[], send: (account: Account) => Promise<Response>, options: { oauth: boolean; signal?: AbortSignal; unavailable?: Set<string>; onSuccess?: (account: Account) => void; onRotate?: (from: string, to: string, status: number) => void } ): Promise<Response> {
	const disabled = new Set(inventory().filter(a => a.disabled).map(a => a.id));
	const candidates = order.filter((a, i) => routable(a) && !disabled.has(a.id) && !options.unavailable?.has(a.id) && order.findIndex(other => other.id === a.id) === i);
	if (!candidates.length) throw new Error("AccountKit: no account ready");
	let response!: Response;
	for (let n = 0; n < candidates.length; n++) {
		const account = candidates[n]!;
		response = await send(account);
		if (response.ok) { recordOutcome(account.id, response, "ok"); options.onSuccess?.(account); break; }
		if (options.signal?.aborted) break;
		const text = await response.clone().text().catch(() => "");
		const quota = isQuota(response.status, text);
		const denied = options.oauth && isOAuthOrganizationDenied(response.status, text);
		recordOutcome(account.id, response, denied ? "oauth_org_denied" : quota ? "quota" : response.status === 401 ? "unauthorized" : "other");
		if (quota) coolDown(account.id, response.headers);
		if (denied) options.unavailable?.add(account.id);
		if ((!quota && !denied && response.status !== 401) || n === candidates.length - 1) break;
		options.onRotate?.(account.id, candidates[n + 1]!.id, response.status);
		await response.body?.cancel().catch(() => undefined);
	}
	return response;
}

/** After a quota answer: cool this account until the reset header (else 30 min), within 1 min to 6 h. */
export function coolDown(id: string, headers: Headers | Record<string, string>, now = Date.now()): number {
	const get = (k: string) => headers instanceof Headers ? headers.get(k) : headers[k];
	const reset = get("anthropic-ratelimit-unified-reset") ?? get("retry-after");
	let t = now + 30 * 60_000;
	if (reset) { const n = Number(reset); if (Number.isFinite(n)) t = n > 1e9 ? n * 1000 : now + n * 1000; else if (Date.parse(reset)) t = Date.parse(reset); }
	const until = Math.min(Math.max(t, now + 60_000), now + 6 * 3600_000);
	// A limit response is not a usage reading. Preserve the reading's original timestamp.
	const all = usage(); all[id] = { ...all[id], coolUntil: until }; write("accounts-usage.json", all);
	accountEvent(id, "limited", { coolUntil: new Date(until).toISOString() });
	return until;
}

/** % left from Anthropic's /api/oauth/usage: the tighter of the 5-hour and weekly windows. */
export function leftFromUsage(d: Record<string, { utilization?: number | null; resets_at?: string } | unknown>): Usage {
	let left: number | undefined, resetsAt: string | undefined;
	const at: Record<string, string | undefined> = {};
	for (const k of ["five_hour", "seven_day"]) {
		const w = d[k] as { utilization?: number | null; resets_at?: string } | null;
		at[k] = w?.resets_at ?? undefined;
		if (w && typeof w.utilization === "number") { const l = Math.max(0, 100 - w.utilization); if (left === undefined || l < left) { left = l; resetsAt = w.resets_at; } }
	}
	return { left, resetsAt, ...(at.five_hour ? { fiveHourResetsAt: at.five_hour } : {}), ...(at.seven_day ? { sevenDayResetsAt: at.seven_day } : {}) };
}

/** % left from ChatGPT's backend-api/wham/usage: the tighter of its windows (5h and/or weekly); 0 once a limit is reached. */
export function leftFromCodexUsage(d: { rate_limit?: { limit_reached?: boolean; primary_window?: { used_percent?: number; reset_at?: number } | null; secondary_window?: { used_percent?: number; reset_at?: number } | null } | null }): Usage {
	let left: number | undefined, resetsAt: string | undefined;
	const rl = d?.rate_limit;
	for (const w of [rl?.primary_window, rl?.secondary_window]) {
		if (w && typeof w.used_percent === "number") {
			const l = Math.max(0, 100 - w.used_percent);
			if (left === undefined || l < left) { left = l; resetsAt = typeof w.reset_at === "number" ? new Date(w.reset_at * 1000).toISOString() : undefined; }
		}
	}
	if (rl?.limit_reached) left = 0;
	return { left, resetsAt };
}

/** Footer text: active account and % left, e.g. "mbench" or "brook 37%". */
export function footerLabel(now = Date.now()): string {
	const a = plan(now)[0];
	if (!a) return "";
	const u = usage()[a.id];
	return a.label + (u?.left !== undefined ? ` ${Math.round(u.left)}%` : "") + (choice() === "auto" ? "" : " (pinned)");
}

/** Stored Claude Code OAuth token of a profile, read-only: <configDir>/.credentials.json, else the macOS keychain
 * item Claude Code uses. Never renews (no claude run); the value never leaves the caller. */
export async function storedClaudeToken(a: Account): Promise<{ value: string; expires: number }> {
	let raw: string | undefined;
	const file = join(a.configDir ?? join(homedir(), ".claude"), ".credentials.json");
	if (existsSync(file)) raw = readFileSync(file, "utf8");
	else if (process.platform === "darwin") {
		const { execFileSync } = await import("node:child_process");
		const service = a.configDir ? `Claude Code-credentials-${crypto.createHash("sha256").update(resolve(a.configDir)).digest("hex").slice(0, 8)}` : "Claude Code-credentials";
		raw = execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
	}
	const o = raw ? JSON.parse(raw)?.claudeAiOauth : undefined;
	if (typeof o?.accessToken !== "string" || typeof o?.expiresAt !== "number") throw new Error("no login");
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
	const url = options.url ?? process.env.PIX_ACCOUNTKIT_USAGE_URL ?? "https://api.anthropic.com/api/oauth/usage";
	const token = options.token ?? (async (a: Account) => { const t = await storedClaudeToken(a); if (t.expires <= Date.now()) throw new Error("login expired"); return t.value; });
	const out: UsageResult[] = [];
	for (const a of accounts("claude").filter(ready)) {
		options.signal?.throwIfAborted();
		if (Date.now() - (usage()[a.id]?.checkedAt ?? 0) < minAge) { out.push({ id: a.id, status: "fresh" }); continue; }
		try {
			const r = await get(url, { headers: { Authorization: `Bearer ${await token(a)}`, "anthropic-beta": "oauth-2025-04-20" }, signal: options.signal });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const u = leftFromUsage(await r.json() as Record<string, unknown>);
			// A real reading with room left ends a stale cooldown (refilled account).
			recordUsage(a.id, { ...u, ...(u.left !== undefined && u.left > 0 ? { coolUntil: undefined } : {}) });
			out.push({ id: a.id, status: "updated" });
		} catch (e) {
			if (options.signal?.aborted) throw e;
			out.push({ id: a.id, status: "failed", error: e instanceof Error ? e.message.slice(0, 80) : "failed" });
		}
	}
	return out;
}


// ---- Phone/footer rows (moved from pix-anthropic/accounts-hub.ts, step 3 of docs/architecture-map.md) ----
const STALE_MS = 15 * 60_000; // Kaji's AccountRouting.staleAfterMs
const helm = () => process.env.PIX_HELM_SESSIONS ?? join(homedir(), ".helm", "sessions");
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
		const last = health[a.id], retryAt = x?.coolUntil;
		return { id: a.id, label: a.label, provider, ...(left !== undefined ? { left } : {}), ...(x?.resetsAt ?? b.resetsAt ? { resetsAt: x?.resetsAt ?? b.resetsAt } : {}), ...(b.window ? { window: b.window } : {}), state,
			...(x?.checkedAt ? { observedAt: x.checkedAt } : {}),
			...(last ? { lastResponse: { status: last.status, reason: last.reason, at: last.at } } : {}),
			...(retryAt ? { retryAt, retryEligible: now >= retryAt && isReady, resting: now < retryAt } : {}), canSwitch: provider === "claude" && isReady };
	});
	return rows;
}


/** Refresh % left for every logged-in account. `current` reads the token of the account in use (it may renew through
 * Claude Code); the others use their stored token only and are skipped while it is expired. (Was pix-anthropic/account-usage.ts.) */
export async function refreshAll(signal: AbortSignal, current: (configDir?: string) => Promise<string>): Promise<void> {
	signal.throwIfAborted();
	const id = plan()[0]?.id;
	await refreshUsage({
		signal,
		token: async a => {
			if (a.id === id) return current(a.configDir);
			const t = await storedClaudeToken(a);
			if (t.expires <= Date.now()) throw new Error("login expired");
			return t.value;
		},
	});
}
