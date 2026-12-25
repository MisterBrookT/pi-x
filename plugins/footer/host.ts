// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to footer on `phi:host:footer`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fastModeActiveFor } from "../shared/fast-mode.ts";
import type { FooterHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): FooterHost => ({ fastModeActiveFor });
