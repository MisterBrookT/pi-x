import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir, platform, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { accounts, claudeKeychainService, forgetLoginStates, loginEnded, loginState, routable } from "../account/accounts.ts";


const execFile = promisify(execFileCallback);

const EXPIRY_SKEW = 5 * 60_000; // Claude Code renews within 5 min of expiry (anthropic.kdl window-ms)
/** How a renewal runs: the request path (routable accounts, 5 min margin, the clock) or the hub's renewal job (brook 12-19,
 * account/claude-renew.ts: any enabled account, 30 min margin, its own clock and the account's email pin). */
interface RenewOptions { margin?: number; now?: () => number; anyState?: boolean; email?: string }
const freshBy = (o: RenewOptions) => (token: { expires: number }) => token.expires > (o.now ?? Date.now)() + (o.margin ?? EXPIRY_SKEW);
const fresh = freshBy({});

const matchingAccounts = (target: string) => accounts().filter(a => resolve(a.configDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")) === target);
/** Recheck live inventory before reading/renewing, including callers holding a stale route. anyState (the renewal job):
 * an enabled account renews whether or not it is routable (dead, organization denied, wrong login are checked elsewhere). */
function profileAccountId(configDir?: string, anyState = false): string {
	const target = resolve(configDir || join(homedir(), ".claude"));
	const matching = matchingAccounts(target);
	const account = matching.find(a => routable(a)) ?? (anyState ? matching.find(a => !a.disabled && !loginState(a).ended) : undefined);
	if (matching.length && !account && matching.some(a => !a.disabled && loginState(a).ended)) throw signedOut();
	if (matching.length && !account) throw new Error("phi-anthropic: Claude account is not routable; enable a ready login without a recent organization denial.");
	return account?.id ?? `profile-${createHash("sha256").update(target).digest("hex").slice(0, 16)}`;
}

/** Serialize token rotation across every Pi process (a refresh token is single-use). */
async function withRenewalLock(configDir: string | undefined, renew: () => Promise<void>, o: RenewOptions): Promise<void> {
	const isFresh = freshBy(o);
	const id = profileAccountId(configDir, o.anyState);
	const directory = process.env.PHI_HOME || join(homedir(), ".phi");
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const path = join(directory, `claude-renew-${encodeURIComponent(id)}.lock`), owner = randomUUID();
	const deadline = Date.now() + 65_000;
	let acquired = false;
	try {
		while (!acquired) {
			profileAccountId(configDir, o.anyState);
			try {
				const file = await open(path, "wx", 0o600);
				acquired = true;
				try { await file.writeFile(owner); } finally { await file.close(); }
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				// A winner may have rotated already (or found the login ended). Never refresh again for it.
				if (isFresh(await readCredentialToken(configDir))) return;
				try {
					const before = await stat(path);
					if (Date.now() - before.mtimeMs >= 60_000) {
						const current = await stat(path);
						if (current.ino === before.ino && current.mtimeMs === before.mtimeMs) await unlink(path);
						continue;
					}
				} catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
				if (Date.now() >= deadline) throw new Error("phi-anthropic: Claude login renewal is busy; retry after the other process finishes.");
				await new Promise(r => setTimeout(r, 100));
			}
		}
		profileAccountId(configDir, o.anyState);
		if (!isFresh(await readCredentialToken(configDir))) await renew();
	} finally {
		// Never remove a replacement owner's lock after a stale-lock takeover.
		if (acquired && await readFile(path, "utf8").catch(() => "") === owner) await unlink(path).catch(() => {});
	}
}

// Direct OAuth refresh, as Claude Code itself does it. Reference to re-check when this breaks: oh-my-pi
// (github.com/can1357/oh-my-pi) packages/catalog/src/compat/rules/auth/anthropic.kdl (refresh block: URL, scopes,
// headers, 5 min window, dead grant), packages/ai/src/registry/engine/refresh.ts (invalid_scope retry),
// packages/ai/src/providers/claude-code-fingerprint.ts (claudeCodeAxiosVersion).
const TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
const CLIENT_ID = Buffer.from("OWQxYzI1MGEtZTYxYi00NGQ5LTg4ZWQtNTk0NGQxOTYyZjVl", "base64").toString("utf8");
const SCOPES = "user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload user:plugins";
const AXIOS_VERSION = "1.15.2";

/** The login has a fixed end (~30 days after `claude auth login`); refresh never extends it. */
class LoginEndedError extends Error {}
const signedOut = () => new LoginEndedError("phi-anthropic: Claude login ended (signed out). Sign in again: CLAUDE_CONFIG_DIR=<dir> claude auth login.");

const renewals = new Map<string, Promise<void>>();
async function renewWithClaude(configDir?: string, o: RenewOptions = {}): Promise<void> {
	let renewal = renewals.get(configDir ?? "");
	if (!renewal) {
		renewal = withRenewalLock(configDir, () => refreshDirect(configDir, o), o);
		renewals.set(configDir ?? "", renewal);
		void renewal.finally(() => { renewals.delete(configDir ?? ""); }).catch(() => {});
	}
	return renewal;
}

/** brook 12-19 (codex guard, Claude too): the login in a profile must be the account's email (`.claude.json` oauthAccount).
 * Another one is refused before any refresh, and so is a refresh answer naming another account; nothing is written. */
const notRenewed = (dir: string, got: string | undefined, want: string) => new Error(`phi-anthropic: login in ${dir} is ${got || "unreadable"}, expected ${want}; not renewed`);
async function expectedEmail(configDir: string | undefined, o: RenewOptions): Promise<string | undefined> {
	const dir = resolve(configDir || join(homedir(), ".claude")), want = o.email ?? matchingAccounts(dir).find(a => !a.disabled && a.email)?.email;
	if (!want) return undefined;
	let got: string | undefined;
	try { got = JSON.parse(await readFile(join(configDir || homedir(), ".claude.json"), "utf8"))?.oauthAccount?.emailAddress; } catch { /* unreadable */ }
	if (got?.toLowerCase() !== want.toLowerCase()) throw notRenewed(dir, got, want);
	return want;
}

async function refreshDirect(configDir?: string, o: RenewOptions = {}): Promise<void> {
	profileAccountId(configDir, o.anyState);
	const want = await expectedEmail(configDir, o);
	const stored = await readCredential(configDir);
	const oauth = stored.claudeAiOauth ?? {};
	if (loginEnded(oauth)) throw signedOut();
	const url = process.env.PHI_CLAUDE_TOKEN_URL || TOKEN_URL;
	const exchange = async (scope?: string) => {
		let res: Response;
		try {
			res = await fetch(url, { method: "POST", signal: AbortSignal.timeout(30_000),
				headers: { "Content-Type": "application/json", Accept: "application/json, text/plain, */*", "User-Agent": `axios/${AXIOS_VERSION}` },
				body: JSON.stringify({ grant_type: "refresh_token", refresh_token: oauth.refreshToken, client_id: CLIENT_ID, ...(scope ? { scope } : {}) }) });
		} catch { throw new Error("phi-anthropic: Claude login refresh could not reach Anthropic; retry shortly."); }
		const body = await res.json().catch(() => ({})) as Record<string, any>;
		return { status: res.status, body };
	};
	let { status, body } = await exchange(SCOPES);
	if (status === 400 && body.error === "invalid_scope") ({ status, body } = await exchange());
	if (status === 400 && body.error === "invalid_grant" && body.error_description !== "account_on_hold") {
		// Dead grant: mark it so nothing retries it, and the account reads as signed out.
		await writeCredential(configDir, { ...stored, claudeAiOauth: { ...oauth, loginEnded: "invalid_grant" } });
		forgetLoginStates();
		throw signedOut();
	}
	if (status < 200 || status >= 300 || typeof body.access_token !== "string" || typeof body.expires_in !== "number") {
		throw new Error(`phi-anthropic: Claude login refresh failed (HTTP ${status}${typeof body.error === "string" ? ` ${body.error.slice(0, 40)}` : ""}).`);
	}
	await saveRefreshed(configDir, stored, body, want, o);
}

/** Write a refresh answer back, merged over what is stored now; an answer naming another account's email is refused. */
async function saveRefreshed(configDir: string | undefined, stored: Awaited<ReturnType<typeof readCredential>>, body: typeof stored, want: string | undefined, o: RenewOptions): Promise<void> {
	const oauth = stored.claudeAiOauth ?? {}, answered = body.account?.email_address;
	if (want && typeof answered === "string" && answered.toLowerCase() !== want.toLowerCase()) throw notRenewed(resolve(configDir || join(homedir(), ".claude")), answered, want);
	const now = (o.now ?? Date.now)();
	const latest = await readCredential(configDir).catch(() => stored); // merge over what is there now
	await writeCredential(configDir, { ...latest, claudeAiOauth: { ...(latest.claudeAiOauth ?? oauth), accessToken: body.access_token,
		refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : oauth.refreshToken, expiresAt: now + body.expires_in * 1000,
		...(typeof body.refresh_token_expires_in === "number" ? { refreshTokenExpiresAt: now + body.refresh_token_expires_in * 1000 } : {}) } });
	forgetLoginStates();
}

async function readCredential(configDir?: string): Promise<Record<string, any>> {
	const raw = await readRaw(configDir);
	try { const v = JSON.parse(raw); if (v && typeof v === "object") return v; } catch {}
	throw new Error("phi-anthropic: Claude Code credentials are malformed. Sign in again with Claude Code.");
}

async function readRaw(configDir?: string): Promise<string> {
	try {
		if (platform() === "darwin") return (await execFile("security", ["find-generic-password", "-s", claudeKeychainService(configDir), "-w"], { maxBuffer: 1024 * 1024, timeout: 5000 })).stdout;
		return await readFile(join(configDir || join(homedir(), ".claude"), ".credentials.json"), "utf8");
	} catch {
		throw new Error("phi-anthropic: Claude Code credentials unavailable. Sign in with Claude Code, or set PHI_ANTHROPIC_API_KEY.");
	}
}

/** Write back where Claude Code reads it: the same keychain item (same account), else <configDir>/.credentials.json.
 * The secret goes through stdin (`security -i`, hex), never on a command line. */
async function writeCredential(configDir: string | undefined, value: Record<string, any>): Promise<void> {
	const json = JSON.stringify(value);
	if (platform() === "darwin") {
		const service = claudeKeychainService(configDir);
		let account = userInfo().username;
		try {
			const { stdout } = await execFile("security", ["find-generic-password", "-s", service], { timeout: 5000 });
			account = /"acct"<blob>="([^"]*)"/.exec(stdout)?.[1] ?? account;
		} catch {}
		if (/["\\\n]/.test(account + service)) throw new Error("phi-anthropic: unexpected keychain item name.");
		await new Promise<void>((done, fail) => {
			const child = execFileCallback("security", ["-i"], { timeout: 10_000 }, e => e ? fail(new Error("phi-anthropic: could not save the refreshed Claude login to the keychain.")) : done());
			child.stdin!.end(`add-generic-password -U -a "${account}" -s "${service}" -X ${Buffer.from(json, "utf8").toString("hex")}\n`);
		});
		return;
	}
	const file = join(configDir || join(homedir(), ".claude"), ".credentials.json"), tmp = `${file}.${randomUUID()}.tmp`;
	await writeFile(tmp, json, { mode: 0o600 });
	await rename(tmp, file);
}

export { claudeKeychainService };

/** configDir: a profile's Claude Code dir (plugins/account); default = Claude Code's own. */
export async function readClaudeToken(configDir = process.env.CLAUDE_CONFIG_DIR): Promise<string> {
	profileAccountId(configDir);
	let token = await readCredentialToken(configDir);
	profileAccountId(configDir);
	if (fresh(token)) return token.value;
	await renewWithClaude(configDir);
	token = await readCredentialToken(configDir);
	profileAccountId(configDir);
	if (!fresh(token)) throw new Error("phi-anthropic: Claude Code token remains expired after renewal. Run Claude Code to renew your login.");
	return token.value;
}

async function readCredentialToken(configDir = process.env.CLAUDE_CONFIG_DIR): Promise<{ value: string; expires: number }> {
	const oauth = (await readCredential(configDir)).claudeAiOauth;
	if (oauth && typeof oauth === "object" && loginEnded(oauth)) throw signedOut();
	const token = oauth?.accessToken, expires = oauth?.expiresAt;
	if (typeof token !== "string" || !token.startsWith("sk-ant-oat") || typeof expires !== "number" || !Number.isFinite(expires)) {
		throw new Error("phi-anthropic: Claude Code OAuth credential is malformed. Sign in again with Claude Code.");
	}
	return { value: token, expires };
}

/** brook 12-19: the hub's renewal job (account/claude-renew.ts). Renews this profile's login when less than `marginMs` is
 * left, through the same lock and merge as requests, for an enabled account whether or not it is routable; refuses a login of
 * another email. Returns the login's end (epoch ms) and whether it was renewed. Never returns the token. */
export async function renewClaudeLogin(configDir: string | undefined, o: { marginMs: number; now?: () => number; email?: string }): Promise<{ renewed: boolean; expires: number }> {
	const opts: RenewOptions = { margin: o.marginMs, now: o.now, anyState: true, email: o.email }, isFresh = freshBy(opts);
	profileAccountId(configDir, true);
	await expectedEmail(configDir, opts);
	const before = await readCredentialToken(configDir);
	if (isFresh(before)) return { renewed: false, expires: before.expires };
	await renewWithClaude(configDir, opts);
	const after = await readCredentialToken(configDir);
	if (!isFresh(after)) throw new Error("phi-anthropic: Claude login remains near its end after renewal.");
	return { renewed: true, expires: after.expires };
}

/** Native provider auth runs in Pi's runtime, including globally installed Pi. */
export const claudeAuth = {
	name: "Claude Code",
	async check({ signal }: { signal: AbortSignal }) {
		signal.throwIfAborted();
		if (process.env.PHI_ANTHROPIC_API_KEY) return { type: "api_key" as const, source: "configured API key" };
		// Only confirm a live Claude Code login exists. An expired token is still "configured" (an ended login is not):
		// renewal belongs to resolve() at request time. Renewing here made
		// model switches fail when several sessions checked at once after the token expired.
		try {
			// brook 11-26: the first account's login was signed out (empty keychain item), so new sessions and 4u's helpers
			// said "No API key found for phi-anthropic" while the other two logins were fine. Any one login will do, as in resolve().
			const ready = accounts().filter(a => routable(a));
			for (const account of ready) {
				try { await readCredentialToken(account.configDir); signal.throwIfAborted(); return { type: "api_key" as const, source: "Claude Code" }; } catch { signal.throwIfAborted(); }
			}
			await new Promise(r => setTimeout(r, 300)); // keychain hiccup: one more pass
			for (const account of ready) {
				try { await readCredentialToken(account.configDir); return { type: "api_key" as const, source: "Claude Code" }; } catch {}
			}
			return undefined;
		} catch {
			signal.throwIfAborted();
			return undefined;
		}
	},
	async resolve({ signal }: { signal: AbortSignal }) {
		signal.throwIfAborted();
		const explicit = process.env.PHI_ANTHROPIC_API_KEY;
		if (explicit) return { auth: { apiKey: explicit }, source: "configured API key" };
		// This token only says "a Claude Code login exists": each request sends the login of the account it was given
		// (stream.ts). So one unreadable login must not stop the turn: any account's token will do here.
		const ready = accounts().filter(a => routable(a));
		if (!ready.length) throw new Error("phi-anthropic: no routable Claude account ready. Sign in or enable an account.");
		let apiKey: string | undefined, failure: unknown;
		for (const account of ready) {
			try { apiKey = await readClaudeToken(account.configDir); break; } catch (e) { failure = e; signal.throwIfAborted(); }
		}
		if (!apiKey) throw failure;
		signal.throwIfAborted();
		return { auth: { apiKey }, source: explicit ? "configured API key" : "Claude Code" };
	},
};

