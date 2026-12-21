// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to the state plugin on `phi:host:state`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { emit } from "../../state/index.ts";
import { commandLabel } from "../../state/agents.ts";
import type { StateHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): StateHost => ({ emit, commandLabel });
