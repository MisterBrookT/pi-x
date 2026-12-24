// brook 12-14: the `agents.workflows` switch (plugins/agents/config.ts). Read live (config.json is cached by mtime), so
// turning it on needs no restart. A config that does not load counts as off.
import { readConfig } from "../shared/config.ts";

export function workflowsOn(): boolean {
	try { return readConfig().agents.workflows; } catch { return false; }
}
