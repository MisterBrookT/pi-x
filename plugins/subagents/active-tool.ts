import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * A resumed session restores its recorded active-tool selection, which can predate `subagent`
 * (pi-subagents 0.87; toolActivation "eager" only skips the loader). Put it back on every session start.
 * Children (PI_SUBAGENT_CHILD) keep the selection their parent gave them.
 */
export function ensureSubagentActive(pi: Pick<ExtensionAPI, "getActiveTools" | "getAllTools" | "setActiveTools">) {
  if (process.env.PI_SUBAGENT_CHILD) return;
  const active = pi.getActiveTools();
  if (active.includes("subagent")) return;
  if (!pi.getAllTools().some(t => t.name === "subagent")) return;
  pi.setActiveTools([...active, "subagent"]);
}
