// The Pi provider ids of pi-x and their other name (milestone 5, 2026-12-25: everything of pix is called pix or pi-*, and old
// sessions still open). Sessions, settings, usage and phi.db keep the name they were written with and are never rewritten, so both
// names stay registered for good and every read maps through here. `current` is the name new data gets; each provider's own PR
// moves it from the old name to the new one.
export interface ProviderId { readonly current: string; readonly other: string }

export const PROVIDERS = {
	anthropic: { current: "phi-anthropic", other: "pi-anthropic" },
	codex: { current: "phi-codex", other: "pi-codex" },
	auto: { current: "phi-auto", other: "pi-auto" },
} as const satisfies Record<string, ProviderId>;

const byName = new Map<string, string>(Object.values(PROVIDERS).flatMap(p => [[p.current, p.current], [p.other, p.current]]));

/** The current name of a provider id; an id that is not ours comes back unchanged. */
export const currentProvider = (id: string): string => byName.get(id) ?? id;

/** A "provider/model" key with its provider in the current name. */
export const currentKey = (key: string): string => {
	const i = key.indexOf("/");
	return i < 0 ? currentProvider(key) : `${currentProvider(key.slice(0, i))}${key.slice(i)}`;
};

/** Both ids name the same provider (either may be old or new). */
export const sameProvider = (a: string, b: string): boolean => currentProvider(a) === currentProvider(b);

/** Both names of the provider `id` belongs to, current first; an id that is not ours is alone. */
export const bothNames = (id: string): string[] => {
	const p = Object.values(PROVIDERS).find(x => x.current === currentProvider(id));
	return p ? [p.current, p.other] : [id];
};
