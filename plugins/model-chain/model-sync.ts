// brook 11-14: "scoped model change should be covered to all sessions" and a model switch goes to "all" sessions.
// One shared file, $PIX_HOME/model-pick.json: {model, scope, modelAt, scopeAt}. A pick (/model, Ctrl+P, phone) or a
// scope change (/scoped-models) in any of brook's sessions is written there; every other session picks it up on its next
// tick and on start. Helper children (PI_SUBAGENT_CHILD) keep the model their parent gave them.
// INTERNAL: Pi has no API to set the scope from a plugin; ctx.getScopedModels() returns the session's own list, which
// is changed in place.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { singleInterval } from "../core/single-timer.ts";

export const SYNC_MS = 2000;
type Shared = { model?: string; modelAt?: number; scope?: string[]; scopeAt?: number };
const file = () => join(process.env.PIX_HOME ?? join(homedir(), ".pix"), "model-pick.json");
export const readShared = (): Shared => { try { return JSON.parse(readFileSync(file(), "utf8")); } catch { return {}; } };
const writeShared = (patch: Shared) => {
	const next = { ...readShared(), ...patch }, f = file(), tmp = `${f}.${process.pid}.tmp`;
	mkdirSync(join(f, ".."), { recursive: true });
	writeFileSync(tmp, JSON.stringify(next)); renameSync(tmp, f);
};
/** The picker brook saved (settings.json enabledModels). brook 11-14: a scope sync never drops one of these; it only
 * adds or reorders. model-sync never writes settings.json. */
const settingsFile = () => join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), "settings.json");
export const savedPicker = (): string[] => { try { const e = JSON.parse(readFileSync(settingsFile(), "utf8")).enabledModels; return Array.isArray(e) ? e.filter((x: unknown) => typeof x === "string" && !x.includes("*")) : []; } catch { return []; } };
const key = (m: any) => (m ? `${m.provider}/${m.id}` : "");
const scopeOf = (ctx: any): string[] => (ctx?.getScopedModels?.() ?? []).map((s: any) => key(s.model));
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function modelSync(pi: ExtensionAPI, opts: { ms?: number; timer?: boolean } = {}) {
	if (process.env.PI_SUBAGENT_CHILD) return { tick: async () => {} };
	let ctx: any, seenModel = 0, seenScope = 0, lastScope: string[] | undefined, applying: string | undefined;
	const tick = async () => {
		if (!ctx) return;
		const s = readShared(), mine = scopeOf(ctx);
		// Scope: a local change goes out; a newer shared one comes in.
		if (lastScope && !same(mine, lastScope) && !(s.scope && same(mine, s.scope))) { const at = Date.now(); writeShared({ scope: mine, scopeAt: at }); seenScope = at; }
		else if (s.scope && (s.scopeAt ?? 0) > seenScope) {
			seenScope = s.scopeAt ?? 0;
			if (!same(mine, s.scope)) {
				const list = ctx.getScopedModels?.();
				const want = [...s.scope, ...savedPicker().filter(k => !s.scope!.includes(k))];
				const models = want.map(k => { const [p, ...id] = k.split("/"); return ctx.modelRegistry?.find?.(p, id.join("/")); }).filter(Boolean);
				if (Array.isArray(list) && models.length === want.length) list.splice(0, list.length, ...models.map((model: any) => ({ model })));
			}
		}
		lastScope = scopeOf(ctx);
		// Model: a newer shared pick comes in.
		if (s.model && (s.modelAt ?? 0) > seenModel) {
			seenModel = s.modelAt ?? 0;
			if (s.model !== key(ctx.model)) {
				const [p, ...id] = s.model.split("/"), m = ctx.modelRegistry?.find?.(p, id.join("/"));
				if (m) { applying = s.model; try { await pi.setModel(m); } catch { /* no auth here: keep */ } finally { applying = undefined; } }
			}
		}
	};
	pi.on("session_start", async (_e: any, next: any) => { ctx = next; lastScope = undefined; await tick(); });
	pi.on("model_select", (e: any) => {
		if (e?.source === "restore" || !e?.model) return;
		const k = key(e.model);
		if (k === applying) return;
		const at = Date.now(); seenModel = at;
		writeShared({ model: k, modelAt: at });
	});
	if (opts.timer !== false) singleInterval("pix-model-sync", () => { void tick().catch(() => {}); }, opts.ms ?? SYNC_MS);
	return { tick };
}
