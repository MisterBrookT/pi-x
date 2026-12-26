// What a provider's answer means for the account that gave it. This table is the only place an HTTP answer is read as
// "limit", "login failed" or neither. Providers send, classify here, and report; they never pick, skip or rest an account.
/** What a limit blocks: one model of the account, or the whole account. */
type Scope = "model" | "account";

export type Outcome =
	| { kind: "ok" }
	/** quota or rate limit: another account, or a later stage, can serve the request */
	| { kind: "limit"; scope: Scope; reset?: number }
	/** the login was refused or could not be read: another account can serve the request */
	| { kind: "auth"; scope: "account"; reason: "unauthorized" | "oauth_org_denied" | "token"; reset?: number }
	/** fast mode is not available for this request: same account again at normal speed */
	| { kind: "fast" }
	/** anything else (5xx, overload, bad request, permission): the error is shown, no account is blamed */
	| { kind: "other" };

const ORG_DENIED_MS = 6 * 3600_000;
const message = (body: string): string => {
	try { const e = JSON.parse(body); return String(e?.error?.message ?? e?.message ?? e?.error?.type ?? ""); }
	// Not JSON: a short plain-text error counts as the message, a long body (an HTML page, an echoed request) does not.
	catch { return body.length <= 300 ? body : ""; }
};
const errorType = (body: string): string => { try { const e = JSON.parse(body); return String(e?.error?.type ?? e?.type ?? ""); } catch { return ""; } };

/** Fast mode rejected (incl. the fast-only 429). Not a limit of the account. */
export function isFastModeUnsupported(status: number, body: string): boolean {
	return (status === 400 && /invalid_request/i.test(body) && /speed/i.test(body) && /not support/i.test(body)) ||
		(status === 400 && /invalid_request/i.test(body) && /fast mode/i.test(body) && /not enabled/i.test(body)) ||
		(status === 429 && /rate_limit_error/i.test(body) && /fast mode/i.test(body));
}
/** The body of a 400 that names thinking or its signature: the history's thinking blocks were not accepted. */
export function isThinkingRefused(body: string): boolean {
	return /thinking|signature/i.test(message(body));
}
/** The exact organization OAuth denial. Unrelated permission 403s are "other". */
export function isOAuthOrganizationDenied(status: number, body: string): boolean {
	if (status !== 403) return false;
	try {
		const e = JSON.parse(body);
		return e?.error?.details?.error_code === "oauth_not_allowed_for_organization"
			|| e?.details?.error_code === "oauth_not_allowed_for_organization"
			|| (e?.error?.type === "permission_error" && e.error.message === "OAuth authentication is currently not allowed for this organization.");
	} catch { return false; }
}
/** The time a limit answer names: anthropic-ratelimit-unified-reset (epoch s) or retry-after (seconds or a date). */
export function resetFrom(headers: Headers | Record<string, string> | undefined, now: number): number | undefined {
	if (!headers) return undefined;
	const get = (k: string) => headers instanceof Headers ? headers.get(k) : headers[k];
	const v = get("anthropic-ratelimit-unified-reset") ?? get("retry-after");
	if (!v) return undefined;
	const n = Number(v);
	if (Number.isFinite(n)) return n > 1e9 ? n * 1000 : now + n * 1000;
	return Date.parse(v) || undefined;
}

/** One Claude (Anthropic) HTTP answer. `oauth`: the request used a Claude Code login, not an API key. */
export function classifyClaude(status: number, body: string, headers?: Headers | Record<string, string>, o: { oauth?: boolean; fast?: boolean; now?: number } = {}): Outcome {
	const now = o.now ?? Date.now();
	if (status >= 200 && status < 300) return { kind: "ok" };
	if (isFastModeUnsupported(status, body)) return o.fast ? { kind: "fast" } : { kind: "other" };
	const get = (k: string) => headers instanceof Headers ? headers.get(k) : headers?.[k];
	// Only a 5-hour or weekly claim says the whole account is out. In doubt, the limit counts for this model only.
	const claim = get("anthropic-ratelimit-unified-representative-claim");
	const scope: Scope = claim === "five_hour" || claim === "seven_day" ? "account" : "model";
	// A 429 that mentions fast mode is never an account limit, whatever its shape.
	if (status === 429) return /fast mode/i.test(body) ? { kind: "other" } : { kind: "limit", scope, reset: resetFrom(headers, now) };
	if (status === 401) return { kind: "auth", scope: "account", reason: "unauthorized" };
	if (o.oauth !== false && isOAuthOrganizationDenied(status, body)) return { kind: "auth", scope: "account", reason: "oauth_org_denied", reset: now + ORG_DENIED_MS };
	// A 400/403 is a limit only when the error itself says so, not when the word appears somewhere in the body.
	if ((status === 400 || status === 403) && (errorType(body) === "rate_limit_error" || /usage limit|credit balance|rate.?limit(ed)? (reached|exceeded)|quota (exceeded|exhausted)/i.test(message(body))))
		return { kind: "limit", scope, reset: resetFrom(headers, now) };
	return { kind: "other" };
}

/** One Codex (ChatGPT) error message from Pi's Codex stream. A usage limit counts for the model only. */
export function classifyCodex(errorMessage: string): Outcome {
	// brook 12-05: a refused or ended login is the account's, not the model's: another account can serve.
	if (/\b401\b|unauthori[sz]ed|invalidated oauth token|token (has )?expired|authentication token is expired|refresh(ing)? (the )?token failed|token refresh failed|invalid_grant/i.test(errorMessage)) return { kind: "auth", scope: "account", reason: "unauthorized" };
	if (/usage limit|usage_limit_reached|usage_not_included|rate_limit_exceeded|hit your ChatGPT usage/i.test(errorMessage)) return { kind: "limit", scope: "model" };
	return { kind: "other" };
}
