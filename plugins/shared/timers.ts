import { quiet, quietly, hostServices, type Host } from "./host-services.ts";

const KEY = Symbol.for("pi-extensions.intervals");
const globals = globalThis as typeof globalThis & { [KEY]?: Map<string, () => void> };
const intervals = () => globals[KEY] ??= new Map();

export function stopInterval(name: string): void {
	const all = intervals(), stop = all.get(name);
	all.delete(name);
	stop?.();
}

export function interval(name: string, fn: () => unknown, ms: number, pi?: Host): ReturnType<typeof setInterval> {
	stopInterval(name);
	const tick = () => { void quiet(fn, pi); };
	const host = pi ? hostServices(pi) : undefined;
	if (host?.singleInterval && host.stopSingle) {
		const handle = host.singleInterval(name, tick, ms), stop = host.stopSingle;
		intervals().set(name, () => stop(name, handle));
		return handle;
	}
	// eslint-disable-next-line no-restricted-syntax -- This is the standalone interval owner; stopInterval replaces a stale timer on reload.
	const handle = setInterval(quietly(tick, pi), ms);
	handle.unref?.();
	intervals().set(name, () => clearInterval(handle));
	return handle;
}
