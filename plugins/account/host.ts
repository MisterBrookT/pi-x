// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the account plugin on `phi:host:account`.
// Gives the plugin phi.db, config.json, the state log, the hub's sign-in and the accounts page on the phone hub.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHubPlugin } from "../shared/hub-plugin.ts";
import { accountsHub, relay } from "./hub.ts";
import { phiStore } from "./phi-host.ts";
import type { AccountHost } from "./store.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): AccountHost => ({
	...phiStore(),
	registerHub: () => registerHubPlugin("accounts", accountsHub(), relay),
});
