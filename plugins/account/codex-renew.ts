// brook 12-19 (codex guard): renewal only writes an account's own dir and refuses another login there: the shared ~/.codex
// is skipped, and codexToken gets the account's email pin (else the account id already in the dir).
// brook 12-19: phi is the only sign-in place and the only renewer of the Codex logins (~/.codex, ~/.codex-crew); a gateway
// reads a stripped copy, so a login must never go stale. Once a day (and 1 min after the hub starts) the hub renews every
// enabled Codex login whose access token ends within 2 days, through phi-codex's codexToken, whose lock (shared/renewal-lock.ts) every Pi process takes too.
// phi.db kv "codex-renew" = { [id]: { at, status } }: the last failed renewal, cleared by a renewal or a new login.
// One log line per renewal or failure; never a token.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { quiet, quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "./store.ts";
import { accounts, loginMtime, sharedCodexDir } from "./accounts.ts";

const RENEW_MARGIN_MS = 2 * 86400_000;
const KEY = "codex-renew";
type Failed = Record<string, { at: number; status: string }>;
const failures = (): Failed => kvGet<Failed>(KEY, {});

/** Renew each enabled Codex login near its end. One failure never stops the others. */
export async function renewCodexLogins(log: (line: string) => void, o: { fetch?: typeof fetch; signal?: AbortSignal; now?: () => number } = {}): Promise<{ id: string; status: "renewed" | "fresh" | "failed"; error?: string }[]> {
	const { codexToken, tokenExpiry } = await import("../phi-codex/codex-auth.ts");
	const { readFileSync } = await import("node:fs");
	const current = (dir: string) => { try { return JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"))?.tokens?.access_token as string | undefined; } catch { return undefined; } };
	const out: { id: string; status: "renewed" | "fresh" | "failed"; error?: string }[] = [], failed = failures();
	for (const a of accounts("codex").filter(a => !a.disabled && a.dir && !sharedCodexDir(a) && existsSync(join(a.dir, "auth.json")))) {
		const before = current(a.dir!);
		try {
			const after = await codexToken(a.dir!, { expect: a.email ? { email: a.email } : undefined, marginMs: RENEW_MARGIN_MS, fetch: o.fetch, signal: o.signal, now: o.now });
			delete failed[a.id];
			if (after === before) { out.push({ id: a.id, status: "fresh" }); continue; }
			log(`codex login ${a.id} renewed, valid until ${new Date(tokenExpiry(after)).toISOString().slice(0, 16)}`);
			out.push({ id: a.id, status: "renewed" });
		} catch (e) {
			const msg = String((e as Error)?.message ?? e), status = /\((\d{3})\)/.exec(msg)?.[1] ?? (/no refresh token/.test(msg) ? "no refresh token" : msg.replace(/^phi-codex: /, "").replace(/^login in \S+ is /, "login is ").slice(0, 80));
			failed[a.id] = { at: (o.now ?? Date.now)(), status };
			log(`codex login ${a.id} renewal failed: ${status}`);
			out.push({ id: a.id, status: "failed", error: status });
		}
	}
	kvSet(KEY, failed);
	return out;
}

/** "renewal failed: <status>" while the last renewal failed and no new login was made since. */
export function renewalProblem(id: string): string | undefined {
	const f = failures()[id], a = accounts("codex").find(x => x.id === id);
	if (!f || !a || loginMtime(a) > f.at) return undefined;
	return `renewal failed: ${f.status}`;
}

const DAY_MS = 86400_000, FIRST_MS = 60_000;
/** The hub job: 1 min after start, then once a day. */
export function startCodexRenew(log: (s: string) => void, o: { firstMs?: number; everyMs?: number } = {}): () => void {
	const stopped = new AbortController();
	const run = () => void quiet(() => renewCodexLogins(log, { signal: stopped.signal }).catch(e => { if (!stopped.signal.aborted) log(`codex renewal: ${(e as Error)?.message ?? e}`); }));
	const first = setTimeout(quietly(run), o.firstMs ?? FIRST_MS), timer = setInterval(quietly(run), o.everyMs ?? DAY_MS);
	first.unref?.(); timer.unref?.();
	return () => { stopped.abort(); clearTimeout(first); clearInterval(timer); };
}
