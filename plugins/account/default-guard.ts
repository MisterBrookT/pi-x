// brook 12-06: "never write pi's default". ~/.pi/agent/settings.json had defaultProvider=<old name>-codex since 12-06 06:51
// (written before the rename, which missed it), so new sessions started on Codex. Phi does not write it: an
// extension's pi.setModel never persists (Pi's setModel(model) without {persist}); only Pi's own user actions do
// (Ctrl+S in /model, /login auto-selecting a model). tests/account/flow-never-writes-default.test.mjs holds phi to it.
// What phi adds: an unknown default provider (an old name from before the rename) is an error that names the fix.
import { PROVIDERS } from "../shared/provider-ids.ts";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentHome } from "../shared/phi-home.ts";

const settingsPath = () => join(agentHome(), "settings.json");
type Default = { provider?: string; model?: string };
const read = (p: string): Record<string, any> | undefined => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return undefined; } };
const readDefault = (p = settingsPath()): Default => { const s = read(p); return { provider: s?.defaultProvider, model: s?.defaultModel }; };

/** The error for a default provider Pi does not know, naming the fix; undefined when it is known (or unset). */
export function unknownDefault(d: Default, find: (provider: string, id: string) => unknown, hasProvider: (provider: string) => boolean): string | undefined {
	if (!d.provider || hasProvider(d.provider) || (d.model && find(d.provider, d.model))) return undefined;
	return `settings.json defaultProvider "${d.provider}" is not a known provider. Fix: set "defaultProvider": "${PROVIDERS.anthropic.current}" in ${settingsPath()}.`;
}

export default function defaultGuard(pi: ExtensionAPI) {
	pi.on("session_start", (_e: any, ctx: any) => {
		const reg = ctx?.modelRegistry, all = (reg?.getAll?.() ?? []) as { provider: string }[];
		const msg = reg && unknownDefault(readDefault(), (p, id) => reg.find?.(p, id), p => all.some(m => m.provider === p));
		if (msg) ctx.ui?.notify?.(msg, "error");
	});
}
