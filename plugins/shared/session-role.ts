/** The session's role: its newest `phi-agent` entry (plugins/agents writes it), else the PHI_AGENT this process started with. */
export function sessionRole(entries: readonly { type?: string; customType?: string; data?: unknown }[], startEnv: string | undefined): string | undefined {
	const last = entries.findLast(e => e?.type === "custom" && e.customType === "phi-agent" && typeof (e.data as { role?: unknown } | undefined)?.role === "string");
	return last ? (last.data as { role: string }).role.slice(0, 40) : startEnv?.trim().slice(0, 40) || undefined;
}
