// brook 12-19 (~/.phi/workers/claude-renew.md): the Mac gateway serves read-only copies of phi's Claude logins, so phi must
// keep them current even when idle. Every 5 min (and 1 min after the hub starts) the hub renews each enabled Claude login
// whose access token ends within 30 min, routable or not (dead, organization denied), through phi-anthropic's
// renewClaudeLogin (the lock in shared/renewal-lock.ts, and its merge). A failure is retried on the next run, 5 min later. A login of another
// email than the account's is refused and nothing is written. This is the one Claude renewal path outside requests.
// phi.db kv "claude-renew" = { [id]: { at, status, expires } }: the last failed renewal and the stored login's end then; a
// renewal or a new login (either changes that end; a keychain login has no file to date) clears it.
// One log line per renewal or failure; never a token.
import { quiet, quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "./store.ts";
import { accounts, loginState, storedClaudeExpiry } from "./accounts.ts";

const MARGIN_MS = 30 * 60_000;
const KEY = "claude-renew";
type Failed = Record<string, { at: number; status: string; expires?: number }>;
const failures = (): Failed => kvGet<Failed>(KEY, {});
type Result = { id: string; status: "renewed" | "fresh" | "failed"; error?: string };

/** "HTTP 500", "signed out", "login is x, expected y; not renewed": short, never a token. */
function short(e: unknown): string {
	const msg = String((e as Error)?.message ?? e).replace(/^phi-anthropic: /, "");
	return /\(HTTP \d{3}/.exec(msg)?.[0].slice(1) ?? (/signed out/i.test(msg) ? "signed out" : msg.replace(/^login in \S+ is /, "login is ").replace(/\.$/, "").slice(0, 80));
}

/** Renew each enabled Claude login near its end. One failure never stops the others. */
export async function renewClaudeLogins(log: (line: string) => void, o: { now?: () => number; signal?: AbortSignal } = {}): Promise<Result[]> {
	const { renewClaudeLogin } = await import("../phi-anthropic/claude-auth.ts");
	const now = o.now ?? Date.now, out: Result[] = [], failed = failures();
	for (const a of accounts("claude").filter(a => !a.disabled && !loginState(a).ended)) {
		o.signal?.throwIfAborted();
		try {
			const r = await renewClaudeLogin(a.configDir, { marginMs: MARGIN_MS, now, ...(a.email ? { email: a.email } : {}) });
			delete failed[a.id];
			if (!r.renewed) { out.push({ id: a.id, status: "fresh" }); continue; }
			log(`claude login ${a.id} renewed, valid until ${new Date(r.expires).toISOString().slice(0, 16)}`);
			out.push({ id: a.id, status: "renewed" });
		} catch (e) {
			if (o.signal?.aborted) throw e;
			const status = short(e);
			failed[a.id] = { at: now(), status, expires: storedClaudeExpiry(a) };
			log(`claude login ${a.id} renewal failed: ${status}`);
			out.push({ id: a.id, status: "failed", error: status });
		}
	}
	kvSet(KEY, failed);
	return out;
}

/** "renewal failed: <status>" while the last renewal failed and no new login was made since. */
export function claudeRenewalProblem(id: string): string | undefined {
	const f = failures()[id], a = accounts("claude").find(x => x.id === id);
	if (!f || !a) return undefined;
	const login = loginState(a); // the row's own keychain read, not a second one
	if (f.expires !== undefined && !login.unknown && (login.expires ?? 0) !== f.expires) return undefined;
	return `renewal failed: ${f.status}`;
}

const EVERY_MS = 5 * 60_000, FIRST_MS = 60_000;
/** The hub job: 1 min after start, then every 5 min, one run at a time. */
export function startClaudeRenew(log: (s: string) => void, o: { firstMs?: number; everyMs?: number } = {}): () => void {
	const stopped = new AbortController();
	let busy = false;
	const run = () => {
		if (busy || stopped.signal.aborted) return;
		busy = true;
		void quiet(() => renewClaudeLogins(log, { signal: stopped.signal }).catch(e => { if (!stopped.signal.aborted) log(`claude renewal: ${(e as Error)?.message ?? e}`); }).finally(() => { busy = false; }));
	};
	const first = setTimeout(quietly(run), o.firstMs ?? FIRST_MS), timer = setInterval(quietly(run), o.everyMs ?? EVERY_MS);
	first.unref?.(); timer.unref?.();
	return () => { stopped.abort(); clearTimeout(first); clearInterval(timer); };
}
