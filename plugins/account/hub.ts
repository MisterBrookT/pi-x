// Accounts on the phone: Kaji's numbers (same data: ~/.phi/config.json accounts, phi.db kv accounts-usage written by
// the hub's usage poll; Kaji's readings from its ~/.helm/sessions cache, read by @brooktang/kaji-quota's rules), which account each
// session last ran on (a record: one route, one account, brook 11-09; no per-session pick). Never any token: only ids, labels and percents.
import { quiet, quietly } from "../core/stale.ts";
import type { HubJob, HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { live } from "./route-decide.ts";
import { evidence, readEvents } from "./route-log.ts";
import { inventory, removeRegistration, lastAccountUsed, rows, sessionAccounts, signInCommand, signinAttach, signinScript, signinSession, type AccountRow } from "./accounts.ts";
import { ensureTmuxServer, PHI_TMUX } from "../core/launch.ts";

/** The account rows (data) plus what the failure log says: an account with a limit or login failure on record shows
 * when it may be tried again. The log is the only place that knows (plugins/account holds no rest times). */
export function accountRows(now = Date.now()): AccountRow[] {
	const events = readEvents(process.env.PHI_HOME ?? join(homedir(), ".phi"), now);
	const failed = live(events, evidence(now), now), list = inventory();
	return rows(now).map(r => {
		// brook 12-18: an account whose last answer was a refused login needs signing in too.
		const a = list.find(x => x.id === r.id);
		if (!r.signIn && a && authFailed(r, events)) r = { ...r, signIn: signInCommand(a) };
		const until = Math.max(0, ...failed.filter(e => e.account === r.id).map(e => e.until));
		return until ? { ...r, retryAt: until, retryEligible: now >= until && r.state !== "signedOut", resting: now < until } : r;
	});
}
/** Its last outcome was a refused login: a 401/403 answer or an `auth` route event, whichever is newer. */
function authFailed(r: AccountRow, events: ReturnType<typeof readEvents>): boolean {
	const ev = events.filter(e => e.account === r.id).sort((x, y) => y.at - x.at)[0], lr = r.lastResponse;
	if (ev && (!lr || ev.at > lr.at)) return ev.kind === "auth";
	return !!lr && (lr.status === 401 || lr.status === 403);
}
export type { AccountRow };

export const relay: RelayRule = (path, method) =>
	method === "POST" && (path === "/api/accounts/remove" || path === "/api/accounts/signin") || method === "GET" && path === "/api/accounts";

/** How the hub talks to its tmux server: run tmux (exit code), and keep the server up (phi#87: only the hub starts it). */
export interface SigninDeps { tmux?: (args: string[]) => Promise<number>; ensure?: (socket: string) => Promise<void> }
const runTmux = (args: string[]) => new Promise<number>(ok => execFile("tmux", args, { env: { ...process.env, SHELL: "/bin/sh" }, timeout: 10_000 }, quietly(e => { const code: unknown = e?.code; ok(!e ? 0 : typeof code === "number" ? code : 1); })));
/** The login of one account (or the Google row) in tmux session signin-<id> on the hub's server, cwd home: created once,
 * reused while it runs, so a second click or a second device views the same login. */
export async function startSignin(id: string, deps: SigninDeps = {}): Promise<{ attach: string; session: string; created: boolean } | undefined> {
	const a = id === "google-agy" ? { provider: "google" } : inventory().find(x => x.id === id);
	if (!a) return undefined;
	const tmux = deps.tmux ?? runTmux, name = signinSession(id);
	await (deps.ensure ?? ensureTmuxServer)(PHI_TMUX);
	const running = await tmux(["-L", PHI_TMUX, "has-session", "-t", `=${name}`]) === 0;
	if (!running && await tmux(["-L", PHI_TMUX, "-f", "/dev/null", "new-session", "-d", "-s", name, "-c", homedir(), signinScript(a)]) !== 0) throw new Error("tmux new-session failed");
	return { attach: signinAttach(id), session: name, created: !running };
}

export const accountsHub = (deps: SigninDeps = {}): HubPlugin => _hub => ({
	route(method, path, body) {
		if (method === "POST" && path === "/api/accounts/remove") return (async () => {
			const input = await body();
			if (input?.confirm !== "unregister-only") return { status: 400, body: { error: "Confirm local unregistration; provider login and credentials will be kept." } };
			if (!removeRegistration(String(input?.id ?? ""))) return { status: 404, body: { error: "Unknown account" } };
			return { status: 200, body: { removed: true, credentialsKept: true } };
		})();
		if (method === "POST" && path === "/api/accounts/signin") return (async () => {
			try {
				const started = await startSignin(String((await body())?.id ?? ""), deps);
				return started ? { status: 200, body: started } : { status: 404, body: { error: "Unknown account" } };
			} catch (e) { return { status: 500, body: { error: `Could not start the sign-in: ${(e as Error)?.message ?? e}` } }; }
		})();
		if (method === "GET" && path === "/api/accounts") return { status: 200, body: { accounts: accountRows() } };
		return undefined;
	},
	summary(session) { const id = lastAccountUsed(session); return id ? { account: id } : undefined; },
	session(session) { const id = lastAccountUsed(session); return id ? { account: id } : undefined; },
});
export { sessionAccounts };

/**
 * The one reader of account usage and the one writer of account usage (phi.db kv accounts-usage; audit 11-13: six writers lost each other's
 * updates, and a reading is the only proof an account has quota again). Every 5 minutes, both families; each session and
 * Kaji only read it.
 */
/** fetch for the usage poll. Sessions get the proxy from Pi (it routes global fetch through https_proxy); this service
 *  is plain Node, whose fetch ignores the proxy, and the providers refuse a direct call from here (HTTP 403). */
export function usageFetch(env: NodeJS.ProcessEnv = process.env): typeof fetch {
	if (!(env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY)) return fetch;
	const undici = createRequire(import.meta.url)("undici");
	const dispatcher = new undici.EnvHttpProxyAgent({ httpProxy: env.http_proxy || env.HTTP_PROXY, httpsProxy: env.https_proxy || env.HTTPS_PROXY, noProxy: env.no_proxy || env.NO_PROXY });
	return ((url: any, init: any) => undici.fetch(url, { ...init, dispatcher })) as typeof fetch;
}

/** One reading of both families -> what failed, as one line ("" when every account was read). */
export async function readUsage(signal: AbortSignal, get: typeof fetch = usageFetch()): Promise<string> {
	const [claude, codex, auth] = await Promise.all([import("../phi-anthropic/account-usage.ts"), import("../phi-codex/usage.ts"), import("../phi-codex/codex-auth.ts")]);
	const [a, b] = await Promise.allSettled([claude.pollAccountUsage(signal, { fetch: get }), codex.pollCodexUsage(signal, { fetch: get, token: (home, signal) => auth.codexToken(home, { signal, fetch: get }) })]);
	const bad = [a, b].flatMap(r => r.status === "rejected" ? [String((r.reason as Error)?.message ?? r.reason)] : (r.value ?? []).filter(x => x.status === "failed").map(x => `${x.id}: ${x.error}`));
	return bad.join("; ");
}

/** Every 5 minutes: fresh enough for the phone rows and routing, light on the providers' usage endpoints. */
const POLL_MS = 5 * 60_000;
/** The first reading 5 s after the service starts, once its own startup work is done. */
const FIRST_MS = 5_000;
/** One reading of both families may take this long before it is dropped. */
const READ_MS = 60_000;
export function startUsagePoll(log: (s: string) => void, o: { everyMs?: number; firstMs?: number; read?: (signal: AbortSignal) => Promise<unknown> } = {}): () => void {
	const stopped = new AbortController();
	// A failure is logged when it changes, not every 5 minutes.
	let said = "";
	const read = o.read ?? (async signal => { const bad = await readUsage(signal); if (bad !== said) log(bad ? `usage poll failed: ${bad}` : "usage poll ok"); said = bad; });
	let busy = false;
	const poll = async () => {
		if (busy || stopped.signal.aborted) return;
		busy = true;
		try { await read(AbortSignal.any([stopped.signal, AbortSignal.timeout(READ_MS)])); }
		catch (e) { if (!stopped.signal.aborted) log(`usage poll: ${(e as Error)?.message ?? e}`); }
		finally { busy = false; }
	};
	const first = setTimeout(quietly(() => void quiet(() => poll())), o.firstMs ?? FIRST_MS), timer = setInterval(quietly(() => void quiet(() => poll())), o.everyMs ?? POLL_MS);
	first.unref?.(); timer.unref?.();
	return () => { stopped.abort(); clearTimeout(first); clearInterval(timer); };
}

// The public hub API (core/hub-plugin.ts): the hub service finds this file and loads these.
export const hub = accountsHub();
export const job: HubJob = log => startUsagePoll(log);
