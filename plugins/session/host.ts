// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the session plugin on `phi:host:session`.
// Everything here may import the Phi base (core/*) and the agents desk: tmux, the hub, restart.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { remoteDefaultPort, remoteHost, remoteTokenPath } from "../core/hub-paths.ts";
import { launchPi } from "../core/launch.ts";
import { tmuxServer } from "../shared/tmux-server.ts";
import { deskNow } from "../agents/desk.ts";
import { restart } from "./restart.ts";
import type { SessionHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): SessionHost => ({
	launchPi,
	get tmux() { return tmuxServer(); },
	hub: { host: remoteHost, port: remoteDefaultPort, tokenPath: remoteTokenPath },
	restart: (name, caller, force) => restart(name, caller, force),
	desk: deskNow,
});
