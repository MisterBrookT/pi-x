// Per-account ChatGPT (Codex) logins. Each account is an official Codex CLI home (CODEX_HOME) whose auth.json the
// CLI wrote. Phi reads the token from there, refreshes it with the same public OAuth client the CLI uses, and writes
// it back atomically at 0600. Tokens are never logged, printed, copied to another file, or sent anywhere but OpenAI.
// The auth.json OPENAI_API_KEY field (paid API) is never read.
import crypto from "node:crypto";
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RENEWAL_REQUEST_MS, withRenewalLock } from "../shared/renewal-lock.ts";

const CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const TOKEN_URL = "https://auth.openai.com/oauth/token";
const AUTH_CLAIM = "https://api.openai.com/auth";
/** Refresh when less than this is left. */
const MARGIN_MS = 5 * 60_000;

interface CodexAuthFile { auth_mode?: string; tokens?: { access_token?: string; refresh_token?: string; id_token?: string; account_id?: string }; last_refresh?: string; [k: string]: unknown }

function jwtClaims(token: string): Record<string, any> | undefined {
	try { return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")); } catch { return undefined; }
}
/** When an access token ends (epoch ms; 0 when unreadable). */
export const tokenExpiry = (access: string): number => expiresAt(access);
export const accountIdOf = (access: string): string | undefined => jwtClaims(access)?.[AUTH_CLAIM]?.chatgpt_account_id;
const expiresAt = (access: string): number => (jwtClaims(access)?.exp ?? 0) * 1000;
/** Who a login is: the id token's email and the ChatGPT account id (from the tokens; never the tokens themselves). */
export function loginOf(tokens: CodexAuthFile["tokens"]): { email?: string; accountId?: string } {
	const id = tokens?.id_token ? jwtClaims(tokens.id_token) : undefined, email = id?.email;
	const accountId = (tokens?.access_token ? accountIdOf(tokens.access_token) : undefined) ?? id?.[AUTH_CLAIM]?.chatgpt_account_id ?? tokens?.account_id;
	return { ...(typeof email === "string" ? { email } : {}), ...(typeof accountId === "string" ? { accountId } : {}) };
}
/** The login a home must hold (brook 12-19: the ChatGPT app signed in to ~/.codex as another account and phi renewed it). */
export interface Expected { email?: string; accountId?: string }
/** Throws "login in <dir> is <got>, expected <want>; not renewed" when the login is not the expected one. */
function assertLogin(home: string, got: { email?: string; accountId?: string }, want: Expected | undefined): void {
	if (want?.email && got.email?.toLowerCase() !== want.email.toLowerCase()) throw new Error(`phi-codex: login in ${home} is ${got.email ?? "unreadable"}, expected ${want.email}; not renewed`);
	if (want?.accountId && got.accountId !== want.accountId) throw new Error(`phi-codex: login in ${home} is ${got.accountId ?? "unreadable"}, expected ${want.accountId}; not renewed`);
}

const authPath = (home: string) => join(home, "auth.json");
function readAuth(home: string): CodexAuthFile {
	return JSON.parse(readFileSync(authPath(home), "utf8"));
}
function writeAuth(home: string, value: CodexAuthFile): void {
	const p = authPath(home), tmp = `${p}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try { writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" }); renameSync(tmp, p); chmodSync(p, 0o600); }
	finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
}

/** A refresh answer must still be this home's login: its id token's email (else the one already here) and its account id. */
function assertSameLogin(home: string, was: CodexAuthFile["tokens"], j: { access_token: string; id_token?: string }, want: Expected | undefined): void {
	const before = loginOf(was), after = loginOf({ access_token: j.access_token, ...(j.id_token ? { id_token: j.id_token } : {}) });
	assertLogin(home, { email: j.id_token ? after.email : before.email, accountId: after.accountId ?? before.accountId }, { email: want?.email, accountId: want?.accountId ?? before.accountId });
}

interface Options { signal?: AbortSignal; now?: () => number; fetch?: typeof fetch; /** refresh when less than this is left (default 5 min) */ marginMs?: number; expect?: Expected }
/** The stored login, refused when it is not the expected one, and its access token if that is good for long enough. */
function usable(home: string, o: Options): { auth: CodexAuthFile; access?: string } {
	const auth = readAuth(home), access = auth.tokens?.access_token;
	assertLogin(home, loginOf(auth.tokens), o.expect);
	return { auth, ...(access && expiresAt(access) - (o.now ?? Date.now)() > (o.marginMs ?? MARGIN_MS) ? { access } : {}) };
}

/** One refresh. The Codex CLI does not take our lock, so a login it (or a new sign-in) wrote meanwhile wins. */
async function refreshLogin(home: string, o: Options): Promise<void> {
	const { auth } = usable(home, o), refresh = auth.tokens?.refresh_token, signIn = `sign in again with: CODEX_HOME=${home} codex login --device-auth`;
	if (!refresh) throw new Error(`phi-codex: no refresh token in ${home}; ${signIn}`);
	const replaced = () => { try { const t = readAuth(home).tokens; return !!t?.access_token && !!t.refresh_token && t.refresh_token !== refresh; } catch { return false; } };
	const res = await (o.fetch ?? fetch)(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: CLIENT_ID }),
		signal: AbortSignal.timeout(RENEWAL_REQUEST_MS),
	});
	if (!res.ok) {
		if (replaced()) return;
		throw new Error(`phi-codex: token refresh failed (${res.status}); ${signIn}`);
	}
	const j = await res.json() as { access_token?: string; refresh_token?: string; id_token?: string };
	if (!j.access_token) throw new Error("phi-codex: token refresh returned no access token");
	assertSameLogin(home, auth.tokens, { access_token: j.access_token, id_token: j.id_token }, o.expect);
	if (replaced()) return;
	writeAuth(home, {
		...auth,
		tokens: { ...auth.tokens, access_token: j.access_token, refresh_token: j.refresh_token ?? refresh, ...(j.id_token ? { id_token: j.id_token } : {}) },
		last_refresh: new Date((o.now ?? Date.now)()).toISOString(),
	});
}

const inflight = new Map<string, Promise<void>>();

/** Wait for `job`, or stop waiting when the caller aborts. The job goes on: a refresh already sent has used up the old token,
 * so its answer must still be saved. */
async function unlessAborted(job: Promise<void>, signal?: AbortSignal): Promise<void> {
	if (!signal) return job;
	signal.throwIfAborted();
	let stop!: () => void;
	const aborted = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener("abort", stop, { once: true }); });
	try { await Promise.race([job, aborted]); } finally { signal.removeEventListener("abort", stop); }
}

/** A valid ChatGPT access token for this Codex home, refreshed in place when it is about to expire, by one process at a time
 * (shared/renewal-lock.ts; the lock sits beside auth.json). With `expect`, a home holding another login is refused (nothing
 * read out, nothing written), and so is a refresh answer for another login. */
export async function codexToken(home: string, options: Options = {}): Promise<string> {
	const { auth, access } = usable(home, options);
	if (auth.auth_mode && auth.auth_mode !== "chatgpt") throw new Error(`phi-codex: ${home} is not a ChatGPT login (no paid API keys)`);
	if (access) return access;
	options.signal?.throwIfAborted();
	let job = inflight.get(home);
	if (!job) {
		job = withRenewalLock(`${authPath(home)}.renew.lock`, {
			fresh: () => !!usable(home, options).access,
			renew: () => refreshLogin(home, options),
			busy: "phi-codex: Codex login renewal is busy; retry after the other process finishes.",
		});
		inflight.set(home, job);
		void job.finally(() => { inflight.delete(home); }).catch(() => {});
	}
	await unlessAborted(job, options.signal);
	const renewed = usable(home, options).auth.tokens?.access_token;
	if (!renewed || expiresAt(renewed) <= (options.now ?? Date.now)()) throw new Error(`phi-codex: the login in ${home} is still expired after its renewal`);
	return renewed;
}
