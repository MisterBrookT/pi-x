// A request to phi's hub on this Mac, each on a connection of its own. Node's fetch keeps connections, the hub closes an idle one
// after 5 s, and a process that stalled past that sends on the closed one: ECONNRESET, with no way to know whether the hub acted
// (2026-12-25). `connection: close` does not help: fetch still sends that request on the old connection.
import { request } from "node:http";
import { hubHost, hubPort } from "./hub-address.ts";
import { quietly } from "./stale.ts";

interface HubRequest { token: string; body?: unknown; port?: number; timeoutMs: number }
export interface HubAnswer { status: number; ok: boolean; /** The JSON answer; undefined when it is not JSON. */ body: unknown }

/** GET, or POST when there is a `body`. Rejects when the hub does not answer in time. Never retried: the call may start something. */
export const hubRequest = (path: string, o: HubRequest): Promise<HubAnswer> => new Promise((ok, bad) => {
	const json = o.body === undefined ? undefined : JSON.stringify(o.body);
	const req = request({ host: hubHost, port: o.port ?? (Number(process.env.PHI_REMOTE_PORT) || hubPort), path, method: json === undefined ? "GET" : "POST", agent: false,
		signal: AbortSignal.timeout(o.timeoutMs), headers: { authorization: `Bearer ${o.token}`, ...(json === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(json) }) } }, res => {
		const parts: Buffer[] = [];
		res.on("data", quietly((d: Buffer) => { parts.push(d); }));
		res.once("error", quietly(bad));
		res.once("end", quietly(() => {
			const status = res.statusCode ?? 0;
			let body: unknown;
			try { body = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* not JSON */ }
			ok({ status, ok: status >= 200 && status < 300, body });
		}));
	});
	req.once("error", quietly(bad));
	req.end(json);
});
