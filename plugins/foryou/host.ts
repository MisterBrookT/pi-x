// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the foryou plugin on `phi:host:foryou`.
// The phone's 4u page and its /api/foryou routes, the strip text on the phone's screen, the event log mirror, and the
// folding of Phi's own loop prompts into one line.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHubPlugin } from "../shared/hub-plugin.ts";
import { loopMessage, loopPromptSummary, quietSummary } from "../shared/loop-message.ts";
import { forYouHub, forYouRelayAllowed } from "./hub.ts";
import type { ForYouHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): ForYouHost => ({
	registerHub: () => registerHubPlugin("foryou", forYouHub(), forYouRelayAllowed),
	loopMessage: loopMessage as ForYouHost["loopMessage"],
	quietSummary,
	loopPromptSummary,
});
