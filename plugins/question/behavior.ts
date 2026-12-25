// Settings > Behavior (phone): a read-only view of "knobs" in ~/.phi/config.json (brook 11-09, 11-20). brook 12-06: config.json
// is hand-edited only, so the phone shows the value and a tap is refused with where to change it.
import { readConfig } from "../shared/config.ts";
import type { HubPlugin } from "../shared/hub-plugin.ts";

export interface Knob { key: string; path: string; label: string; help: string; unit: string; def: number; min: number; max: number; /** Value that turns it off, shown as "Off". */ off?: number; choices: number[] }

/** The knobs shown in Settings. Order = order in Settings. */
const KNOBS: Knob[] = [
	// brook 11-17: how long a finished subagent row stays in the rows (the result stays in the chat).
	{ key: "subagentCloseSeconds", path: "knobs.subagents.closeAfterSeconds", label: "Close finished subagents after", help: "A done, failed or stopped subagent row leaves after this; its result stays in the chat. Change it in ~/.phi/config.json.", unit: "s", def: 60, min: 0, max: 86400, choices: [0, 10, 60, 300, 1800] },
];
export function behavior(key: string): number {
	const k = KNOBS.find(x => x.key === key); if (!k) throw new Error(`unknown behavior ${key}`);
	return k.path.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], readConfig()) as number;
}
export const behaviorRows = () => KNOBS.map(k => ({ ...k, value: behavior(k.key) }));

/** Phone: GET /api/behavior lists the knobs; POST is refused (config.json is hand-edited only). */
export const behaviorRelayAllowed = (path: string, method: string) => path === "/api/behavior" && (method === "GET" || method === "POST");
export const behaviorHub = (): HubPlugin => () => ({
	route(method, path) {
		if (path !== "/api/behavior") return undefined;
		if (method === "GET") return { status: 200, body: { knobs: behaviorRows() } };
		if (method === "POST") return { status: 409, body: { error: "Change it in ~/.phi/config.json on the Mac (hand-edited only)." } };
		return undefined;
	},
});
