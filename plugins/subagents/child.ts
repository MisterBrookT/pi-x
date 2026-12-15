import { createToolSearchExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * What Phi adds inside a subagent child (PI_SUBAGENT_CHILD=1). pi-subagents loads Phi's plugins there as ambient
 * extensions, so these come from the plain npm package plus this file, no patch (brook 12-15).
 */

/** @public used by tests via jiti. brook 05-13: children get the parent's tools, so they also need Pi's CLI-only tool_search to load deferred ones. */
export function addToolSearch(pi: ExtensionAPI) {
  pi.on("session_start", () => {
    if (pi.getAllTools().some(t => t.name === "tool_search")) return;
    Promise.resolve(createToolSearchExtension()(pi)).catch(() => {});
  });
}

/** @public used by tests via jiti. brook 12-15 (coordination review 2g): a brief's `name: <task-name>` line is the child's name, not its first words.
 *  pi-subagents names a child "<agent>: <first 60 chars of the task>"; that becomes "<agent>: <task-name>". */
export function taskSessionName(name: string | undefined): string | undefined {
  const m = name && /^([A-Za-z][\w-]*): name:\s*([A-Za-z0-9._-]+)/.exec(name);
  return m ? `${m[1]}: ${m[2]}` : undefined;
}

function nameFromBrief(pi: ExtensionAPI) {
  const fix = () => { const next = taskSessionName(pi.getSessionName()); if (next) pi.setSessionName(next); };
  pi.on("session_start", fix);
  pi.on("before_agent_start", fix);
}

export function registerChild(pi: ExtensionAPI) {
  addToolSearch(pi);
  nameFromBrief(pi);
}
