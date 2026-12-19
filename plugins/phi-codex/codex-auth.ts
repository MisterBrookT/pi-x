// Per-account ChatGPT (Codex) logins. Each account is an official Codex CLI home (CODEX_HOME) whose auth.json the
// CLI wrote. Phi reads the token from there, refreshes it with the same public OAuth client the CLI uses, and writes
// it back atomically at 0600. Tokens are never logged, printed, copied to another file, or sent anywhere but OpenAI.
// The auth.json OPENAI_API_KEY field (paid API) is never read.
import crypto from "node:crypto";
import { chmodSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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

const authPath = (home: string) => join(home, "auth.json");
function readAuth(home: string): CodexAuthFile {
	return JSON.parse(readFileSync(authPath(home), "utf8"));
}
function writeAuth(home: string, value: CodexAuthFile): void {
	const p = authPath(home), tmp = `${p}.${process.pid}.${crypto.randomUUID()}.tmp`;
	try { writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" }); renameSync(tmp, p); chmodSync(p, 0o600); }
	finally { try { unlinkSync(tmp); } catch { /* renamed */ } }
}

const inflight = new Map<string, Promise<string>>();

/** A valid ChatGPT access token for this Codex home, refreshed in place when it is about to expire. */
export async function codexToken(home: string, options: { signal?: AbortSignal; now?: () => number; fetch?: typeof fetch; /** refresh when less than this is left (default 5 min) */ marginMs?: number } = {}): Promise<string> {
	const now = options.now ?? Date.now, MARGIN = options.marginMs ?? MARGIN_MS;
	const current = readAuth(home);
	const access = current.tokens?.access_token;
	if (current.auth_mode && current.auth_mode !== "chatgpt") throw new Error(`phi-codex: ${home} is not a ChatGPT login (no paid API keys)`);
	if (access && expiresAt(access) - now() > MARGIN) return access;
	const running = inflight.get(home);
	if (running) return running;
	const job = (async () => {
		const fresh = readAuth(home); // another process (Codex CLI, another Pi) may have refreshed meanwhile
		const a = fresh.tokens?.access_token;
		if (a && expiresAt(a) - now() > MARGIN) return a;
		const refresh = fresh.tokens?.refresh_token;
		if (!refresh) throw new Error(`phi-codex: no refresh token in ${home}; sign in again with: CODEX_HOME=${home} codex login --device-auth`);
		const res = await (options.fetch ?? fetch)(TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: CLIENT_ID }),
			signal: options.signal,
		});
		if (!res.ok) throw new Error(`phi-codex: token refresh failed (${res.status}); sign in again with: CODEX_HOME=${home} codex login --device-auth`);
		const j = await res.json() as { access_token?: string; refresh_token?: string; id_token?: string };
		if (!j.access_token) throw new Error("phi-codex: token refresh returned no access token");
		writeAuth(home, {
			...fresh,
			tokens: { ...fresh.tokens, access_token: j.access_token, refresh_token: j.refresh_token ?? refresh, ...(j.id_token ? { id_token: j.id_token } : {}) },
			last_refresh: new Date(now()).toISOString(),
		});
		return j.access_token;
	})();
	inflight.set(home, job);
	try { return await job; } finally { inflight.delete(home); }
}
