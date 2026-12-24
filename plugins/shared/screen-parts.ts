// What this session shows right now, for the other pi-x plugins: the status row (the footer writes it) and the helper rows
// (subagents). The footer's strip, /btw and the Otty tab read it here. Phi's chat page gets the same parts when Phi is there.
// On globalThis: each plugin may load its own copy of this module.
import { hostServices, type Host } from "./host-services.ts";
import type { SubagentRow } from "./subagent-line.ts";

export interface StatusPart { text: string; kind: "wait" | "jobs" | "other"; spin: boolean }
interface Parts { status?: StatusPart; statusText?: string; subagents?: SubagentRow[] }
const parts = (): Parts => ((globalThis as { __pixScreen?: Parts }).__pixScreen ??= {});

export function setPart<K extends keyof Parts>(pi: Host, key: K, value: Parts[K]): void {
	parts()[key] = value;
	hostServices(pi).setScreenPart?.(key, value);
}
/** The status row's text, also while Pi works. */
export const statusText = (): string | undefined => parts().statusText;
/** "Waiting on phi": the status row when it is a wait. */
export const waitText = (): string | undefined => parts().status?.kind === "wait" ? parts().status?.text : undefined;
export const runningSubagents = (): number => (parts().subagents ?? []).slice(0, 12).filter(r => r.running !== false).length;
