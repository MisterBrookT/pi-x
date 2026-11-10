/** Chat wait checks: 30, then 60 min, then the agent picks (brook 11-10: one fixed schedule, nothing to configure). */
export const WAIT_CHECKS = [30, 60] as const;
/** "No check scheduled": the agent must pick. Larger than any real time, so min() and due checks skip it. */
export const NO_CHECK = Number.MAX_SAFE_INTEGER;
export const clock = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
