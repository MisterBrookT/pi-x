import { hostPart, quiet } from "../shared/host-services.ts";
import { bindAccountHost } from "../account/store.ts";
import type { host } from "../fast-mode/host.ts";
/**
 * phi-anthropic — Anthropic provider for pi, ported from omp (oh-my-pi).
 *
 * PORTED CODE. The Anthropic logic here is derived from omp
 * (@oh-my-pi/pi-coding-agent, @oh-my-pi/pi-ai) v17.4.2 — MIT, (c) Mario Zechner,
 * Can Bölük, Stencil Labs, Inc. See THIRD_PARTY_NOTICES.md.
 *
 * Reads Claude Code's existing subscription credential for each request, without
 * refreshing or storing it in Pi. The built-in anthropic provider is unchanged.
 * Set PI_ANTHROPIC_API_KEY (or the older PHI_ANTHROPIC_API_KEY) to use API credits instead.
 *
 * WHY THIS EXISTS
 * omp ships raw .ts under node_modules and targets bun, so a pi extension
 * cannot import it (Node: "Stripping types is currently unsupported for files
 * under node_modules"). Its Anthropic logic is therefore ported here in pure
 * Node-compatible TypeScript, including a BigInt XXH64 that replaces bun's
 * native Bun.hash.xxHash64 (verified 836/836 against bun — see compare-bun.ts).
 *
 * DIVERGENCES FROM pi 0.83.0's BUILT-IN ANTHROPIC PROVIDER
 *   token URL      api.anthropic.com/v1/oauth/token   (pi: platform.claude.com)
 *   user-agent     claude-cli/2.1.322 (external, claude-desktop)  (pi: claude-cli/2.1.75)
 *   identity       "You are a Claude agent...Agent SDK"  (pi: "You are Claude Code...")
 *   max_tokens     clamped to 64k on OAuth              (pi: sends model.maxTokens)
 *   tool names     prefixed `_`                         (pi: renamed to Read/Write/Bash)
 *   extras         billing header + cch attestation, X-Stainless-*, bootstrap identity
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { piCatalog } from "../shared/pi-catalog.ts";
import { PROVIDERS, bothNames, sameProvider } from "../shared/provider-ids.ts";
import { claudeAuth } from "./claude-auth.ts";
import { createPhiAnthropicStream } from "./stream.ts";

// The current name; the provider is registered under both names (shared/provider-ids.ts) so old and new sessions resolve.
const PROVIDER_ID: string = PROVIDERS.anthropic.current;
// Account usage moves slowly and the endpoint is rate limited: refresh every 5 minutes.
const BASE_URL = "https://api.anthropic.com";

type ModelSpec = {
	id: string;
	name: string;
	contextWindow: number;
	maxTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	compat?: Record<string, unknown>;
};

/**
 * The model list is Pi's own Anthropic catalog (pi-ai dist/providers/data/anthropic.json), so a new Claude model shows
 * up here with a Pi update and no code change (brook 11-27). Dated snapshots (…-20251001) are left out. Only Phi's own
 * differences are kept below. `maxTokens` stays at the true model ceiling; the OAuth 64k clamp is per request (stream.ts).
 */
const COMPAT_KEYS = ["forceAdaptiveThinking", "supportsTemperature", "supportsStrictTools"];
/** Phi-only differences from the catalog, by id. */
const OVERRIDES: Record<string, Partial<ModelSpec> & { compat?: Record<string, unknown> }> = {
	"claude-fable-5-2": { compat: { supportsTemperature: false } },
	"claude-fable-5-1": { compat: { supportsTemperature: false } },
	"claude-fable-5": { compat: { supportsTemperature: false } },
	"claude-sonnet-5": { compat: { supportsTemperature: undefined } },
	"claude-sonnet-4-5": { contextWindow: 1000000 },
};
/** Models Phi offers that the catalog does not list (yet). */
export const EXTRA: ModelSpec[] = [
	// Pi 1.8.0 dropped it from its catalog (brook 12-04, nightly bump); Phi keeps offering it, 1M as before.
	{ id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5 (phi)", contextWindow: 1000000, maxTokens: 64000, cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, compat: { supportsStrictTools: true } },
	{ id: "claude-mythos-5", name: "Claude Mythos 5 (phi)", contextWindow: 1000000, maxTokens: 128000, cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 }, compat: { forceAdaptiveThinking: true, supportsTemperature: false, supportsStrictTools: true } },
];
export function claudeModels(catalog: any[] = piCatalog("anthropic")): ModelSpec[] {
	const fromCatalog = catalog.filter(m => /^claude-/.test(m.id) && !/-\d{8}$/.test(m.id)).map((m): ModelSpec => {
		const o = OVERRIDES[m.id] ?? {}, { tiers: _t, ...cost } = m.cost ?? {};
		const compat: Record<string, unknown> = {};
		for (const k of COMPAT_KEYS) if (m.compat && k in m.compat) compat[k] = m.compat[k];
		for (const [k, v] of Object.entries(o.compat ?? {})) { if (v === undefined) delete compat[k]; else compat[k] = v; }
		const name = `${String(m.name).replace(/ \(latest\)$/, "")} (phi)`;
		return { id: m.id, name, contextWindow: o.contextWindow ?? m.contextWindow, maxTokens: o.maxTokens ?? m.maxTokens, cost, compat };
	});
	return [...fromCatalog, ...EXTRA.filter(e => !fromCatalog.some(m => m.id === e.id))];
}
const MODELS: ModelSpec[] = claudeModels();

/** Providers brook retired (11-04: phi-claude-cli). A session pinned to one moves to phi-anthropic with the same model. */
const RETIRED_PROVIDERS = ["phi-claude-cli"];
export function retiredTarget(model: { provider: string; id: string } | undefined, ids = MODELS.map(m => m.id)): string | undefined {
	return model && RETIRED_PROVIDERS.includes(model.provider) && ids.includes(model.id) ? model.id : undefined;
}
/** brook 12-09 (phi-3): a restart (`pi --session <file>`) restores the model before phi-anthropic's auth check has run, so
 *  Pi's restore says "no auth", falls back to the built-in `anthropic` twin with the same id, and writes no model_change.
 *  The session's last model_change still names phi-anthropic: that pick is what this session should run on. */
export function lostPickTarget(model: { provider: string; id: string } | undefined, branch: readonly { type?: string; provider?: string; modelId?: string }[] = [], ids = MODELS.map(m => m.id)): string | undefined {
	if (!model || model.provider !== "anthropic" || !ids.includes(model.id)) return undefined;
	const pick = [...branch].reverse().find(e => e?.type === "model_change");
	return pick?.provider && sameProvider(pick.provider, PROVIDER_ID) && pick.modelId === model.id ? model.id : undefined;
}
const branchOf = (ctx: { sessionManager?: { getBranch?: () => never[] } } | undefined): never[] => { try { return ctx?.sessionManager?.getBranch?.() ?? []; } catch { return []; } };
/** pi.setModel refuses a provider whose auth check has not finished yet; run that check for phi-anthropic first. */
type AuthRegistry = { hasConfiguredAuth?: (m: unknown) => boolean; refresh?: (o: object) => Promise<unknown> };
async function ensureAuthChecked(registry: AuthRegistry, model: unknown): Promise<void> {
	if (registry.hasConfiguredAuth?.(model)) return;
	try { await registry.refresh?.({ providers: [PROVIDER_ID], allowNetwork: false }); } catch {}
}
export async function moveRetiredProvider(pi: ExtensionAPI, ctx: any): Promise<void> {
	const retired = retiredTarget(ctx?.model), id = retired ?? lostPickTarget(ctx?.model, branchOf(ctx));
	if (!id) return;
	const next = ctx.modelRegistry?.find?.(PROVIDER_ID, id);
	if (!next) return;
	const from = ctx.model.provider;
	await ensureAuthChecked(ctx.modelRegistry, next);
	if (await pi.setModel(next)) { try { ctx.ui.notify(`Moved from ${from}${retired ? " (retired)" : ""} to ${PROVIDER_ID}/${id}`, "info"); } catch {} }
}

/** `pi --model claude-opus-5-5`: Pi refuses an id without a provider when two signed-in providers have it. So at such a start
 *  the other name waits until Pi has picked its model (session_start); every later load in the process registers both. */
const STARTED = Symbol.for("pix.anthropic.started");
const started = globalThis as { [STARTED]?: boolean };
function bareModelStart(argv = process.argv): boolean {
	const at = argv.indexOf("--model");
	return !started[STARTED] && at >= 0 && !argv.includes("--provider") && !(argv[at + 1] ?? "").includes("/");
}

export default async function (pi: ExtensionAPI) {
	bindAccountHost(pi);
	const fast = hostPart<ReturnType<typeof host>>(pi, "fast-mode");
	const debug = process.env.PHI_ANTHROPIC_DEBUG === "1";
	const stream = createPhiAnthropicStream({ debug, fastModeActiveFor: fast.fastModeActiveFor, recordFastModeFallback: fast.recordFastModeFallback });

	const auth = { apiKey: claudeAuth };
	const register = (id: string) => pi.registerProvider({
		id,
		name: "Anthropic Subscription (phi)",
		baseUrl: BASE_URL,
		auth,
		streamSimple: stream,
		stream,
		// The other name resolves (a saved session, a setting) but is not offered: the model list shows each model once.
		...(id === PROVIDER_ID ? {} : { filterModels: () => [] }),
		getModels: () => MODELS.map((m) => ({
			provider: id,
			id: m.id,
			name: m.name,
			api: "anthropic-messages" as const,
			baseUrl: BASE_URL,
			reasoning: true,
			input: ["text", "image"] as ("text" | "image")[],
			cost: m.cost,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			compat: m.compat as any,
		})),
	});
	const waits = bareModelStart();
	for (const id of bothNames(PROVIDER_ID)) if (id === PROVIDER_ID || !waits) register(id);

	// Usage is read by the always-running hub service (remote/hub/hub-service.ts), not by each session.
	if (typeof pi.on === "function") pi.on("session_start", (_e, ctx) => {
		if (waits && !started[STARTED]) register(PROVIDERS.anthropic.other);
		started[STARTED] = true;
		void quiet(() => moveRetiredProvider(pi, ctx), pi);
	});

	if (debug) {
		process.stderr.write(
			`[phi-anthropic] registered provider ${bothNames(PROVIDER_ID).join(" and ")} with ${MODELS.length} models\n`,
		);
	}
}
