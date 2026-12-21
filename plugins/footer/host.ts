// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to footer on `phi:host:footer`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { setScreenPart, statusPart, PLACE } from "../core/screen-state.ts";
import { setOrderedWidget } from "../core/widget-order.ts";
import { fastModeActiveFor } from "../core/fast-mode.ts";
import { AUTO_KEY, effectiveAutoModel, modelLabel } from "../core/model-auto.ts";
import { stripText, stripExtra } from "../core/strip-line.ts";
import { openQuestions } from "../core/question-events.ts";
import { talkQueueText, talkText } from "../core/talk.ts";
import { sessionContextUsage, sessionEntries } from "../core/session-cache.ts";
import type { FooterHost } from "./index.ts";

const autoThinking = (pi: Pick<ExtensionAPI, "events">): string | undefined => { const q: { thinking?: string } = {}; pi.events.emit("phi:auto-model:query", q); return q.thinking; };

export const host = (_pi: Pick<ExtensionAPI, "events">): FooterHost => ({
	setScreenPart: setScreenPart as FooterHost["setScreenPart"], statusPart, setOrderedWidget, fastModeActiveFor, AUTO_KEY,
	effectiveAutoModel: effectiveAutoModel as FooterHost["effectiveAutoModel"], autoThinking: autoThinking as FooterHost["autoThinking"], modelLabel,
	stripText: input => stripText({ ...input, extra: stripExtra() }), openQuestions,
	talkText, talkQueueText, place: PLACE, sessionEntries, sessionContextUsage,
});
