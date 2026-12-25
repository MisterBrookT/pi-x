import { PROVIDERS, currentKey } from "./provider-ids.ts";
/** Auto's own router key; plugins/account/chain.ts registers that virtual model and answers the query below. */
export const AUTO_KEY = `${PROVIDERS.auto.current}/auto`;
type ModelLike = { provider: string; id: string; name?: string };
/** Auto under either provider name (phi-auto/auto or pi-auto/auto): a model, a "provider/id" key, or nothing. */
export function isAuto(m: ModelLike | string | undefined | null): boolean {
	if (!m) return false;
	return currentKey(typeof m === "string" ? m : `${m.provider}/${m.id}`) === AUTO_KEY;
}
type Bus = { events?: { emit?(name: string, data: unknown): void } };

/** Under Auto: the model it routes to now and the thinking level that route sends. */
export function autoRoute(pi: Bus): { model?: ModelLike; thinking?: string } {
	const q: { model?: ModelLike; thinking?: string } = {};
	pi.events?.emit?.("phi:auto-model:query", q);
	return q;
}

/** The one model label (brook 11-04): "Auto: GPT-6.1 Sol, low" when Auto is selected, else "<model> low". */
export function modelLabel(selected: ModelLike | undefined, effective: ModelLike | undefined, thinking?: string): string {
	if (!selected) return "no-model";
	const level = thinking && thinking !== "off" ? thinking : "";
	if (!isAuto(selected)) return [selected.id, level].filter(Boolean).join(" ");
	const real = effective && !isAuto(effective) ? effective.name || effective.id : "";
	return [`Auto${real ? `: ${real}` : ""}`, level].filter(Boolean).join(", ");
}
