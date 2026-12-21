export const SUBAGENT_THINKING = ["same", "off", "minimal", "low", "medium", "high", "xhigh"] as const;
export interface SubagentKnobs { thinking: typeof SUBAGENT_THINKING[number]; closeAfterSeconds: number }
// brook 12-14 (/pulse: workers spent 20k-token thinking turns at 200k context): worker and scout think low by default.
export const SUBAGENT_DEFAULTS: SubagentKnobs = { thinking: "low", closeAfterSeconds: 60 };

export const subagentKnobs = (knobs?: unknown): SubagentKnobs => ({ ...SUBAGENT_DEFAULTS, ...(knobs as { subagents?: Partial<SubagentKnobs> } | undefined)?.subagents });
