// Network failures of provider requests (brook 12-24): a dropped connection, a timeout, a refused connection. They say nothing
// about an account, so they have their own log and routing never reads it: phi.db log kind "network-failure".
// Repeats are counted: per hour and cause, the first failure is written at once and the others as one row with their count when
// that hour is over (until then they are in kv "network-failures-open"). Only fixed words, an error code and the host name are
// kept, never a message, URL, header or proxy address.
import { currentProvider } from "../shared/provider-ids.ts";
import { kvUpdate, logAdd } from "./store.ts";

const HOUR_MS = 3600_000;
const KIND = "network-failure", OPEN = "network-failures-open";
interface Cause { cause: string; code?: string }
interface Row extends Cause { provider: string; host: string; proxy: boolean; count: number; last: number }

const CAUSES: [RegExp, string][] = [
	[/before secure TLS connection/i, "dropped before TLS"],
	[/HTTP Tunneling/i, "refused by proxy"],
	[/\bECONNREFUSED\b/, "refused"],
	[/TIMEDOUT\b|TIMEOUT\b|TimeoutError|timed out|connect timeout/, "timeout"],
	[/\b(ENOTFOUND|EAI_AGAIN)\b/, "name not found"],
	[/\b(EHOSTUNREACH|ENETUNREACH|ENETDOWN|EADDRNOTAVAIL)\b/, "no route"],
	[/\b(ECONNRESET|EPIPE|UND_ERR_SOCKET)\b|^terminated|^WebSocket (error|closed)/, "dropped"],
	[/\b(CERT_|ERR_TLS|ERR_SSL|EPROTO\b|SELF_SIGNED|UNABLE_TO_)/, "TLS failed"],
];
/** A provider's error known only as text counts when it starts like a transport error: an HTTP answer may quote one. */
const TRANSPORT = /^(fetch failed|terminated|WebSocket error|WebSocket closed( (1001|1005|1006|1012)\b|$)|WebSocket connect timeout|Codex SSE response headers timed out)/;

const chain = (e: unknown): Error[] => { const out: Error[] = []; for (let x = e; x instanceof Error && out.length < 6; x = x.cause) out.push(x); return out; };
/** What a network failure was; undefined when the error is something else. */
export function networkCause(error: unknown): Cause | undefined {
	const errors = chain(error), codes = errors.map(e => (e as { code?: unknown }).code).filter((c): c is string => typeof c === "string");
	let text = String(error ?? "");
	if (errors.length) {
		const transport = codes.length || errors.some(e => e.name === "TimeoutError" || TRANSPORT.test(e.message));
		if (!transport) return undefined;
		text = [errors[0]!.message, ...errors.map(e => `${e.name} ${e.message}`), ...codes].join("\n");
	} else if (!TRANSPORT.test(text)) return undefined;
	const cause = CAUSES.find(([re]) => re.test(text))?.[1];
	if (!cause) return undefined;
	const code = codes.at(-1) ?? /\(([A-Z][A-Z0-9_]+)\)$/.exec(text)?.[1];
	return { cause, ...(code && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? { code } : {}) };
}

/** Whether Pi's fetch sends this host through the proxy named in the environment. */
function proxied(url: URL, env = process.env): boolean {
	const http = env.http_proxy ?? env.HTTP_PROXY, https = env.https_proxy ?? env.HTTPS_PROXY;
	if (!(url.protocol === "http:" ? http : https || http)) return false;
	const skip = (env.no_proxy ?? env.NO_PROXY ?? "").toLowerCase().split(/[,\s]+/).filter(Boolean).map(s => s.replace(/:\d+$/, "").replace(/^\*?\./, ""));
	return !skip.some(s => s === "*" || url.hostname === s || url.hostname.endsWith(`.${s}`));
}

const noted = new WeakSet<Error>();
/** Record a failed request if the network was the reason. The same error is recorded once, however often it is passed on. */
export function noteNetworkFailure(provider: string, url: string, error: unknown, now = Date.now()): void {
	const why = networkCause(error), errors = chain(error);
	if (!why || errors.some(e => noted.has(e))) return;
	for (const e of errors) noted.add(e);
	try {
		const u = new URL(url), what = { provider: currentProvider(provider), host: u.hostname, ...why, proxy: proxied(u) }, key = JSON.stringify(what);
		const write: { row: Row; at: number }[] = [];
		kvUpdate<Record<string, { from: number; row: Row }>>(OPEN, {}, open => {
			write.length = 0;
			for (const [k, o] of Object.entries(open)) if (now - o.from >= HOUR_MS) { if (o.row.count) write.push({ row: o.row, at: o.row.last }); delete open[k]; }
			const mine = open[key];
			if (mine) mine.row = { ...mine.row, count: mine.row.count + 1, last: now };
			else { write.push({ row: { ...what, count: 1, last: now }, at: now }); open[key] = { from: now, row: { ...what, count: 0, last: now } }; }
			return open;
		});
		for (const w of write) logAdd(KIND, w.row, w.at);
	} catch { /* the log is unwritable: the request's own error stands */ }
}
