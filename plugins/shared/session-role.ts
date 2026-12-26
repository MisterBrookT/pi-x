/** The session's role: its newest `phi-agent` entry (plugins/agents writes it), else the PHI_AGENT this process started with. */
export function sessionRole(entries: readonly { type?: string; customType?: string; data?: unknown }[], startEnv: string | undefined): string | undefined {
	const last = entries.findLast(e => e?.type === "custom" && e.customType === "phi-agent" && typeof (e.data as { role?: unknown } | undefined)?.role === "string");
	return last ? (last.data as { role: string }).role.slice(0, 40) : startEnv?.trim().slice(0, 40) || undefined;
}

/** How a subagent child learns its role: pi-subagents hands `extensionBindings` to the child's extensions as JSON in this variable. */
const ROLE_BINDING = "phi.role/1";
/** The entry in which a child says that it moved to another model, or that a login was refused. */
export const MODEL_NOTE = "phi-model-note";
export const childRoleBinding = (role: string) => ({ [ROLE_BINDING]: { role } });
export function childRole(env: NodeJS.ProcessEnv = process.env): string | undefined {
	if (env.PI_SUBAGENT_CHILD !== "1" || !env.PI_SUBAGENT_EXTENSION_BINDINGS) return undefined;
	try {
		const role = (JSON.parse(env.PI_SUBAGENT_EXTENSION_BINDINGS) as Record<string, { role?: unknown } | undefined>)[ROLE_BINDING]?.role;
		return typeof role === "string" ? role : undefined;
	} catch { return undefined; }
}
