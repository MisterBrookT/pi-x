// The Phi app answers a plugin's `phi:host:footer` query with plugins/footer/host.ts; tests that exercise the Phi footer
// make their fake Pi answer the same way, and `phi:services:query` with the store Phi's page reads. Not a test file (the runner only takes *.test.mjs).
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { host } = await jiti.import("../../plugins/footer/host.ts");
const { setScreenPart } = await jiti.import("../../plugins/core/screen-state.ts");
export function withPhiHost(pi) {
	const emit = pi.events.emit.bind(pi.events);
	pi.events.emit = (name, data) => {
		if (name === "phi:host:footer") return Object.assign(data, host(pi));
		if (name === "phi:services:query") Object.assign(data, { setScreenPart });
		return emit(name, data);
	};
	return pi;
}
