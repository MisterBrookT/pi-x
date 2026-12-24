// Phi-only: loaded by the Phi host (never by plain Pi), which hands it to question on `phi:host:question`.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { brookOnline, markBrookMessage, offlineNote } from "../core/ask-timeout.ts";
import { trackQuestion } from "../core/question-events.ts";
import type { QuestionHost } from "./index.ts";

export const host = (_pi: Pick<ExtensionAPI, "events">): QuestionHost => ({
	brookOnline: (now?: number) => brookOnline(now),
	offlineNote,
	markBrookMessage: () => markBrookMessage(),
	trackQuestion: trackQuestion as QuestionHost["trackQuestion"],
});
