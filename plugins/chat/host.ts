// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the chat plugin on `phi:host:chat`.
// Everything here may import the Phi base (core/*): the tmux server, the hub, phi.db.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hubPort, hubHost, hubTokenPath } from "../shared/hub-address.ts";
import { tmuxServer } from "../shared/tmux-server.ts";
import { readFileSync } from "node:fs";
import { startAsleep } from "./alert.ts";
import { livePiPid } from "./live-session-id.ts";
import type { ChatHost } from "./index.ts";

async function groups() {
	try {
		const token = readFileSync(hubTokenPath, "utf8").trim();
		const res = await fetch(`http://${hubHost}:${hubPort}/api/groups`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) });
		return res.ok ? ((await res.json()) as { groups?: { id: string; members: string[] }[] }).groups ?? [] : [];
	} catch { return []; }
}

export const host = (_pi: Pick<ExtensionAPI, "events">): ChatHost => ({
	wake: startAsleep,
	livePiPid: session => livePiPid(session, tmuxServer()),
	groups,
});
