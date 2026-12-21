// Test helper: run an account test under the Phi app, i.e. with Phi's store (phi.db, config.json, the state log) bound, as
// host.ts does in a Phi session. Import it first: `import "./phi-host.mjs";`. The plain-Pi side is tests/account/standalone.test.mjs.
import { bindAccountHost } from "../../plugins/account/store.ts";
import { phiStore } from "../../plugins/account/phi-host.ts";
bindAccountHost(phiStore());

/** The Phi host's shared services as a Pi extension (what Phi answers on `phi:services:query`): config and the installed config
 * parts, so Auto's role defaults and catalog resolve as in a Phi session. */
export const phiServices = async pi => {
	const { readConfig, configDefaults } = await import("../../plugins/core/config.ts");
	const { installedConfig } = await import("../../plugins/core/installed-config.ts");
	pi.events.on("phi:services:query", services => Object.assign(services, { readConfig, configDefaults, installedConfig }));
};
