// The Pi provider ids of pi-x and their other name (milestone 5, 2026-12-25: everything of pix is called pix or pi-*, and old
// sessions still open). Sessions, settings, usage and phi.db keep the name they were written with and are never rewritten, so both
// names stay registered for good and every read maps through here. `current` is the name new data gets;
// Codex moves to pi-codex in its own PR, after a real call under that name.
export interface ProviderId { readonly current: string; readonly other: string }

export const PROVIDERS = {
	anthropic: { current: "pi-anthropic", other: "phi-anthropic" },
	codex: { current: "phi-codex", other: "pi-codex" },
	auto: { current: "pi-auto", other: "phi-auto" },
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

const STARTED = Symbol.for("pix.providers.started");
const started = globalThis as { [STARTED]?: boolean };

type Starts = { on?: (event: "session_start", handler: () => void) => void };

/** `pi --model <id>` without a provider: Pi refuses it when two signed-in providers have the id, so until Pi has picked its
 * model only the current name may be registered. False once a session started: a later load in the process has both. */
export function bareModelStart(pi: Starts, argv: readonly string[] = process.argv): boolean {
	pi.on?.("session_start", () => { started[STARTED] = true; });
	const at = argv.indexOf("--model");
	return !started[STARTED] && at >= 0 && !argv.includes("--provider") && !(argv[at + 1] ?? "").includes("/");
}

/** Register a provider under both its names; at a bare --model start the other one follows at session_start. */
export function registerNames(pi: Starts, id: string, register: (id: string) => void): void {
	const [current, ...others] = bothNames(id);
	let waits = bareModelStart(pi);
	register(current!);
	if (!waits) others.forEach(register);
	else pi.on?.("session_start", () => { if (waits) { waits = false; others.forEach(register); } });
}
