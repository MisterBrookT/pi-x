// pi-x's own copy of phi's plugins/core/loop-message.ts (2026-12-25): the same shared keys, so both see one state when phi is there.
// The shape of a proactive loop prompt, shared by the plugin that writes it and remote (shows it as one line).
import { messageKindOf } from "./message-kinds.ts";
/**
 * A loop task Phi itself wrote (card answer or handoff, from proactive-store) reads as one short line on
 * screen: the loop and what brook picked; the full prompt stays in the message and behind Details.
 * Only Phi's own prompt shapes match, so brook's own prose is never folded.
 */
export function loopPromptSummary(text: string): { title: string; you?: string } | undefined {
	const body = /^(?:\(Picked up again[^\n]*\n\n)?A proactive loop from [^\n]*:\n\n\*\*(.+)\*\*\nWhy: /m;
	const tapped = text.match(/^brook tapped "(.+?)" on loop [\w-]+\./), own = text.match(/^brook answered loop [\w-]+ with his own instruction\. Do this instead of the suggested step:\n([\s\S]*?)\n\n\(The loop, for context:\)\n/);
	const head = tapped || own;
	if (!head && !/^(?:\(Picked up again[^\n]*\n\n)?A proactive loop from /.test(text)) return undefined;
	const title = text.match(body)?.[1] ?? text.match(/^\*\*(.+)\*\*\nWhy: /m)?.[1];
	if (!title || !/\nWhen you stop, record where the loop stands/.test(text)) return undefined;
	return { title, ...(head ? { you: head[1] } : {}) };
}
/** Phi's own loop prompts go into Pi as this custom message: the model reads the full text, screens show one line. */
const LOOP_MESSAGE = "phi-loop";
export const loopMessage = (text: string) => {
	const s = loopPromptSummary(text);
	return s ? { customType: LOOP_MESSAGE, content: text, display: true, details: s } : undefined;
};

/**
 * Automatic inputs (a plugin's registered message kind, chat from other sessions) read as one quiet
 * line on screen; the model still gets the full text, and Details shows it. brook's own prose never matches.
 */
export function quietSummary(text: string): string | undefined {
	const kind = messageKindOf(text);
	if (kind) return kind.summary(text);
	const chat = text.match(/^\[chat (\w+) from session "([^"]+)"/);
	if (chat) return `${chat[1] === "reply" ? "Reply" : chat[1] === "handoff" ? "Handoff" : chat[1] === "ask" ? "Question" : "Note"} from ${chat[2]}`;
	return undefined;
}
