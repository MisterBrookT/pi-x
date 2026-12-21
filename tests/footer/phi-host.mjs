// The Phi app answers a plugin's `phi:host:footer` query with plugins/footer/host.ts; tests that exercise the Phi footer
// make their fake Pi answer the same way. Not a test file (the runner only takes *.test.mjs).
import { createJiti } from "jiti";
const { host } = await createJiti(import.meta.url).import("../../plugins/footer/host.ts");
export function withPhiHost(pi) {
	const emit = pi.events.emit.bind(pi.events);
	pi.events.emit = (name, data) => name === "phi:host:footer" ? Object.assign(data, host(pi)) : emit(name, data);
	return pi;
}
