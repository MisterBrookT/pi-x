// Test helper: run an account test under the Phi app, i.e. with Phi's store (phi.db, config.json, the state log) bound, as
// host.ts does in a Phi session. Import it first: `import "./phi-host.mjs";`. The plain-Pi side is tests/account/standalone.test.mjs.
import { bindAccountHost } from "../../plugins/account/store.ts";
import { phiStore } from "../../plugins/account/phi-host.ts";
bindAccountHost(phiStore());
