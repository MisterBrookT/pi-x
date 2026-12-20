/**
 * brook 12-21 ("Auto: Fable 5.2", "Auto: Neon"): the model Auto routes to, by its short name. The registry names stay as
 * they are (/model lists them); the footer drops the vendor word and the "(phi)" tag: "Claude Fable 5.2 (phi)" -> "Fable 5.2",
 * "Gemini Neon" -> "Neon", "GPT-6.3 Astra (phi)" -> "Astra 6.3".
 */
/** @public for tests */
export function shortName(name: string): string {
	const n = name.replace(/\s*\(phi\)$/, "").replace(/^(Claude|Gemini)\s+/, "");
	const gpt = /^GPT-(\S+)\s+(.+)$/.exec(n);
	return gpt ? `${gpt[2]} ${gpt[1]}` : n;
}
export const shortModel = <M extends { id: string; name?: string }>(m: M | undefined): M | undefined => m?.name ? { ...m, name: shortName(m.name) } : m;
