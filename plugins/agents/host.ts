// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the agents plugin on `phi:host:agents`.
// The desk claim (phi.db), the board links (the hub), the workflows switch (config.json) and the real-home refusal.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { homeRefusal } from "../shared/phi-home.ts";
import { claimDesk, deskClaimedAt, deskNow, isLive, leaveDesk, linkMetas, linkUnderDesk } from "./desk.ts";
import { hubClient } from "./run.ts";
import { workflowsOn } from "./settings.ts";
import type { AgentsHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): AgentsHost => ({
	hub: hubClient(),
	workflowsOn,
	homeRefusal,
	desk: { now: deskNow, claimedAt: deskClaimedAt, claim: claimDesk, leave: leaveDesk, isLive, linkMetas, linkUnderDesk },
});
