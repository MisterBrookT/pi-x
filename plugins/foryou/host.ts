// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the foryou plugin on `phi:host:foryou`.
// The phone's 4u page and its /api/foryou routes, the strip text on the phone's screen, the event log mirror, and the
// folding of Phi's own loop prompts into one line.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHubPlugin } from "../core/hub-plugin.ts";
import { loopMessage, loopPromptSummary, quietSummary } from "../core/loop-message.ts";
import { setStripPart } from "../core/strip-line.ts";
import { forYouHub, forYouRelayAllowed } from "./hub.ts";
import type { ForYouHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): ForYouHost => ({
	registerHub: () => registerHubPlugin("foryou", forYouHub(), forYouRelayAllowed),
	setStripPart: setStripPart as ForYouHost["setStripPart"],
	loopMessage: loopMessage as ForYouHost["loopMessage"],
	quietSummary,
	loopPromptSummary,
});
