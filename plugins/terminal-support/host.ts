// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to terminal-support on `phi:host:terminal-support`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { liveActivity } from "../core/live-line.ts";
import { currentLiveSession } from "../core/live-session.ts";
import type { TerminalHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): TerminalHost => ({ liveSession: currentLiveSession, activity: liveActivity });
