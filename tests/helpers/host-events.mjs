// The real Phi discovery path on a small synchronous test bus.
import { fileURLToPath } from "node:url";
import { registerServices } from "../../plugins/remote/session/services.ts";

export function hostEvents() {
	const listeners = new Map();
	const events = {
		on(name, handler) {
			if (!listeners.has(name)) listeners.set(name, new Set());
			const group = listeners.get(name);
			group.add(handler);
			return () => group.delete(handler);
		},
		emit(name, data) { for (const handler of listeners.get(name) ?? []) handler(data); },
	};
	registerServices({ events, on() {} }, [fileURLToPath(new URL("../..", import.meta.url))]);
	return events;
}
