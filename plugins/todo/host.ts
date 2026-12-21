// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to todo on `phi:host:todo`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { nativeCallText } from "../core/tool-summary.ts";
import { setScreenPart } from "../core/screen-state.ts";
import { setOrderedWidget } from "../core/widget-order.ts";
import { planFromResult } from "../core/plan-state.ts";
import type { TodoHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): TodoHost => ({ setScreenPart: setScreenPart as TodoHost["setScreenPart"], setOrderedWidget, nativeCallText, planFromResult });
