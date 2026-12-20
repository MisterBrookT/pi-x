// brook 12-21 (tools): 304 phi-anthropic 'fetch failed' errors said nothing more; undici puts the reason (ECONNRESET, a
// TLS drop, the proxy refusing) in `cause`, and the session error must name it.
/** "fetch failed: <deepest cause> (<code>)", as pi-ai's own providers report it (pi-ai utils/error-body withCauseDetail;
 * Pi's extension loader serves only pi-ai's main entry, so the same rule is kept here). */
export function withCause(error: Error): string {
	let deepest: (Error & { code?: unknown }) | undefined, cur: unknown = error.cause;
	for (let i = 0; i < 5 && cur instanceof Error; i++) { deepest = cur; cur = cur.cause; }
	if (!deepest) return error.message;
	let detail = (deepest.message || deepest.name).trim();
	const code = deepest.code;
	if ((typeof code === "string" || typeof code === "number") && !detail.includes(String(code))) detail = detail ? `${detail} (${code})` : String(code);
	return !detail || error.message.includes(detail) ? error.message : error.message ? `${error.message}: ${detail}` : detail;
}
