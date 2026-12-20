// brook 12-21 (desk, 18:39): after a switch to Auto routed to Neon, an agy turn ran with zero Pi tools. The guard: an
// antigravity-acp request whose tool list is empty while the session has active tools never runs; it fails with a clear
// error, so Auto moves to the next model and a picked agy model shows the error. Each agy request also leaves one phi.db
// log row (kind "agy-request") naming its tool count, to tell an empty Pi tool list from a stale agy MCP session.
//
// Hook: Pi's before_provider_request. pi-agy-acp's streamPi (pi-stream.ts:105) calls options.onPayload, which Pi wires to
// this event for every provider, so one place covers Auto and a picked model. Pi swallows a handler's throw (it only logs
// it), so the refusal returns a payload whose `model` getter throws: pi-agy-acp's validateReplacement (pi-stream.ts:63)
// reads it inside streamPi's try, and the error becomes the turn's errorMessage.
//
// Not guarded (lead 1): a reused agy session whose MCP link to the bridge is dead. The bridge and its handshakes live in
// pi-agy-acp's closure (index.ts:141, mcp-bridge.ts:112); nothing reaches them from outside, so it is only logged.
import { logAdd } from "../core/phidb.ts";

export const AGY_PROVIDER = "antigravity-acp";
export const NO_TOOLS = "agy request carried no tools; refusing to answer tool-less";
const FIRST_NAMES = 5;

/** A payload pi-agy-acp rejects with `message` (its validateReplacement reads `model` first). */
export const refusal = (message: string) => ({ get model(): string { throw new Error(message); }, messages: [] });

/** One log row per agy request; returns a refusal when the request carried no tools but the session has some. */
export function agyRequest(payload: unknown, o: { session: string; active: number; first: boolean; onRefuse?: () => void }): unknown {
	const p = (payload ?? {}) as { model?: unknown; tools?: unknown };
	const names = Array.isArray(p.tools) ? p.tools.map((t: { name?: unknown }) => String(t?.name)) : [];
	const refused = !names.length && o.active > 0;
	try {
		logAdd("agy-request", { session: o.session, model: p.model, tools: names.length, first: names.slice(0, FIRST_NAMES), active: o.active, newConversation: o.first, ...(refused ? { refused: true } : {}) });
	} catch { /* a log row never blocks a request */ }
	if (!refused) return undefined;
	o.onRefuse?.();
	return refusal(NO_TOOLS);
}
