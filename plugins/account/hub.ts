// Accounts on the phone: Kaji's numbers (same data: ~/.phi/config.json accounts, phi.db kv accounts-usage written by
// the hub's usage poll; Kaji's readings from its ~/.helm/sessions cache, read by @brooktang/kaji-quota's rules), which account each
// session last ran on (a record: one route, one account, brook 11-09; no per-session pick). Never any token: only ids, labels and percents.
import { quiet, quietly } from "../shared/stale.ts";
import type { HubJob, HubPlugin, RelayRule } from "../core/hub-plugin.ts";
import { createRequire } from "node:module";
import { accountRows } from "./account-rows.ts";
import { bindAccountHost } from "./store.ts";
import { phiStore } from "./phi-host.ts";
import { readAgyUsage } from "./agy.ts";
import { agyBinary, agySignedIn, refreshAgyLogin, inventory, removeRegistration, lastAccountUsed, sessionAccounts } from "./accounts.ts";
import { startCodexRenew } from "./codex-renew.ts";
import { startClaudeRenew } from "./claude-renew.ts";
import { checkFinished, notePoll, signinInput, signinStatus, startSignin, type SigninDeps } from "./signin.ts";

export { accountRows };

const SIGNIN = /^\/api\/accounts\/signin\/([\w-]{1,64})$/, INPUT = /^\/api\/accounts\/signin\/([\w-]{1,64})\/input$/;
export const relay: RelayRule = (path, method) =>
	method === "POST" && (path === "/api/accounts/remove" || path === "/api/accounts/signin" || INPUT.test(path)) || method === "GET" && (path === "/api/accounts" || SIGNIN.test(path));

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
		if (method === "GET" && SIGNIN.test(path)) return (async () => {
			const st = await signinStatus(SIGNIN.exec(path)![1]!, deps);
			return st ? { status: 200, body: st } : { status: 404, body: { error: "Unknown account" } };
		})();
		if (method === "POST" && INPUT.test(path)) return (async () => signinInput(INPUT.exec(path)![1]!, (await body())?.text, deps))();
		if (method === "GET" && path === "/api/accounts") return (async () => { await checkFinished(deps).catch(() => {}); return { status: 200, body: { accounts: accountRows() } }; })();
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
	const [a, b] = await Promise.allSettled([claude.pollAccountUsage(signal, { fetch: get }), codex.pollCodexUsage(signal, { fetch: get, token: (home, signal) => auth.codexToken(home, { signal, fetch: get, expect: codexPin(home) }) })]);
	for (const r of [a, b]) if (r.status === "fulfilled") notePoll(r.value ?? []);
	// brook 12-19: Google's Gemini quota (`agy usage`), when agy is installed and signed in.
	const bin = agyBinary();
	if (bin && agySignedIn()) await readAgyUsage(bin).catch(() => undefined);
	const bad = [a, b].flatMap(r => r.status === "rejected" ? [String((r.reason as Error)?.message ?? r.reason)] : (r.value ?? []).filter(x => x.status === "failed").map(x => `${x.id}: ${x.error}`));
	return bad.join("; ");
}

/** The login a Codex dir must hold: its account's email pin (brook 12-19: the poll renews too, so it refuses another login). */
const codexPin = (home: string) => { const e = inventory().find(a => a.provider === "codex" && a.dir === home)?.email; return e ? { email: e } : undefined; };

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

/** While a sign-in is pending, its row turns green this soon after the login ends (phi's page asks every 3 s). */
const SIGNIN_CHECK_MS = 2_000, AGY_LOGIN_MS = 60_000;
/** The two things a read of the rows must not do itself: finish pending sign-in checks, and ask agy whether it is signed in.
 *  With no sign-in pending, a check is one read of phi.db. */
export function startLoginChecks(o: { deps?: SigninDeps; checkMs?: number; agyMs?: number } = {}): () => void {
	let busy = false;
	const check = async () => { if (busy) return; busy = true; try { await checkFinished(o.deps); } finally { busy = false; } };
	const checks = setInterval(quietly(() => void quiet(check)), o.checkMs ?? SIGNIN_CHECK_MS), agy = setInterval(quietly(refreshAgyLogin), o.agyMs ?? AGY_LOGIN_MS);
	checks.unref?.(); agy.unref?.();
	refreshAgyLogin();
	return () => { clearInterval(checks); clearInterval(agy); };
}

// The public hub API (core/hub-plugin.ts): the hub service finds this file and loads these. The hub service has no Pi, so
// it takes Phi's store here (store.ts); under a Phi session, host.ts hands the same one to the plugin.
bindAccountHost(phiStore());
export const hub = accountsHub();
/** The usage poll, the login checks, the daily Codex login renewal (codex-renew.ts) and the 5-min Claude one (claude-renew.ts), one job: the
 * hub API takes one per plugin. */
export const job: HubJob = log => { const stops = [startUsagePoll(log), startLoginChecks(), startCodexRenew(log), startClaudeRenew(log)]; return () => { for (const s of stops) s(); }; };
