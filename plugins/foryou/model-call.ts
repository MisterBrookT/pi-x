// The filter/judge model call with a fallback: Codex hit its usage limit on 11-01 13:50 UTC and ~99% of filter calls
// failed for 37 h (messages read, never judged). Now a quota error moves the call to a fallback model on the Claude
// subscription, and the quota itself is reported as a blocker, so it is never silent again.

/** A model error that will not go away by retrying: usage limit, rate limit, out of credits. */
export const isQuota = (error: string) => /usage limit|rate.?limit|quota|insufficient.?(credit|balance)|exceeded your|\b429\b|extra usage/i.test(error);

/** brook 12-05: a dead login (or no Codex account left) also moves the call to the other provider. */
const isAuth = (error: string) => /\b401\b|unauthori[sz]ed|invalidated oauth token|token (has )?expired|token refresh failed|invalid_grant|no ChatGPT account ready/i.test(error);

/** A refused or missing login, not a limit: it stays until someone signs in, so Health must hear it. One fixed text: the raw error
 *  can hold a request id or a time, and a changed text would start the streak again and be a new alert. The raw one is in the log. */
export const loginError = (error: string): string | undefined => !isQuota(error) && isAuth(error) ? "login refused, sign in again" : undefined;
/** What the round records as the model's error: its own failure, else a refused login that the fallback covers. */
export const roundModelError = (failed: string | undefined, q: { model: string; login?: string } | undefined): string | undefined =>
	failed ? loginError(failed) ?? failed : q?.login && `${q.model}: ${q.login}`;

export type Runner = (prompt: string, model: string) => Promise<string>;
export interface CallNote { quota?: { model: string; error: string }; used: string }

/**
 * Try the main model; on a quota error try the fallback (once per call). `skipMain` (set after a quota error,
 * cleared after a while) avoids paying a failing call per batch while the limit lasts.
 */
export async function askWithFallback(run: Runner, prompt: string, model: string, fallback: string | undefined, skipMain = false): Promise<{ out: string } & CallNote> {
	if (!skipMain || !fallback || fallback === model) {
		try { return { out: await run(prompt, model), used: model }; }
		catch (e) {
			const error = (e as Error).message;
			if (!fallback || fallback === model || !isQuota(error) && !isAuth(error)) throw e;
			return { out: await run(prompt, fallback), used: fallback, quota: { model, error } };
		}
	}
	return { out: await run(prompt, fallback), used: fallback, quota: { model, error: "usage limit (still cooling down)" } };
}

/** The health line for brook: which model is out of quota and whether the fallback carries the work. */
export function quotaProblem(q: { model: string; since: string; fallbackOk: boolean; login?: string } | undefined, fallback: string): { text: string; since: string }[] {
	if (!q) return [];
	return [{ text: `${q.login ? `Login: ${q.model}'s login was refused` : `Quota: ${q.model} reached its usage limit`}; ${q.fallbackOk ? `messages are filtered by ${fallback} meanwhile` : "the fallback failed too, messages are not being filtered"}`, since: q.since }];
}

/**
 * brook 12-02: the round's model failed with one same error for hours (a stale login) and only showed as a health line.
 * The streak of one same error (a success or a different error restarts it); the health runner fails at 3.
 */
export function modelErrorStreak(prev: { error: string; n: number } | undefined, error: string | undefined): { error: string; n: number } | undefined {
	if (!error) return undefined;
	return { error, n: prev?.error === error ? prev.n + 1 : 1 };
}

/** Chars of chat batches one round sends; a normal round's whole prompt is ~13k. */
export const BATCH_BUDGET = 8_000;
/** brook 12-02: the chats that fit in `budget` chars (always at least one) go now, the rest later, so a backlog never times out. */
export function takeBudget<T>(batches: T[], budget: number): { now: T[]; later: T[] } {
	let used = 0, i = 0;
	for (; i < batches.length; i++) { const n = JSON.stringify(batches[i]).length; if (i && used + n > budget) break; used += n; }
	return { now: batches.slice(0, i), later: batches.slice(i) };
}
