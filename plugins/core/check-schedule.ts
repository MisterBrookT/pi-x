/**
 * Check schedules for delegated work (chat handoffs, subagent runs), like a background job's reminder:
 * fixed = every N min; exponential = N, 2N, 4N… capped at 1 h.
 */
import { knob } from "./knobs.ts";
export type CheckMode = "fixed" | "exponential" | "steps";
/** steps: the default for chat waits: 15, 30 min, then the agent picks (`ask`: no next check until it does). */
export type Check = { mode: CheckMode; every: number; n: number; next: number; ask?: boolean };
/** The minutes in knobs.json wait.checks before "auto" (auto = the agent picks the next check). Read live. */
const steps = (): number[] => knob("wait.checks").filter((x): x is number => typeof x === "number");
/** "No check scheduled": the agent must pick. Larger than any real time, so min() and due checks skip it. */
export const NO_CHECK = Number.MAX_SAFE_INTEGER;
export const CHECK_DEFAULT_MIN = 15;
export const CHECK_MAX_MS = 60 * 60_000;
export const checkDelay = (c: Pick<Check, "mode" | "every">, n: number) => c.mode === "steps" ? (n < steps().length ? steps()[n] * 60_000 : NO_CHECK) : c.mode === "fixed" ? c.every : Math.min(c.every * 2 ** n, Math.max(c.every, CHECK_MAX_MS));
/** A schedule, or undefined for "off". `minutes` defaults to 15. */
export function makeCheck(mode: string | undefined, minutes?: number, at = Date.now()): Check | undefined {
	if (mode === "steps") return { mode, every: steps()[0] * 60_000, n: 0, next: at + steps()[0] * 60_000 };
	if (mode !== "fixed" && mode !== "exponential") return undefined;
	const every = Math.max(1, Math.min(minutes ?? CHECK_DEFAULT_MIN, 24 * 60)) * 60_000;
	return { mode, every, n: 0, next: at + every };
}
/** After a check fired at `now`: the next one. */
export const advance = (c: Check, now: number): Check => {
	const d = checkDelay(c, c.n + 1);
	return d >= NO_CHECK ? { ...c, n: c.n + 1, next: NO_CHECK, ask: true } : { ...c, n: c.n + 1, next: now + d };
};
/** The agent picked the next check after the default steps ran out: in `minutes`, fixed from then on. */
export const pickNext = (c: Check, minutes: number, now: number): Check => ({ mode: "fixed", every: minutes * 60_000, n: c.n, next: now + minutes * 60_000 });
export const clock = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
