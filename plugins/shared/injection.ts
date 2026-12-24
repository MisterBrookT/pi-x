import type { ExtensionAPI, MessageRenderer } from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text } from "@earendil-works/pi-tui";
import { registerRenderer } from "./message-renderer.ts";

/** Text pi-x puts into a session's context (brook 11-09 "transparency"): the model gets the full text, brook sees the same
 *  message as Pi's box, "[kind]" and a summary that expands to the full text. `passive`: a state note, not new input. */
interface Injection { kind: string; summary: string; text: string; passive?: boolean; details?: Record<string, unknown> }

/** brook 11-17 "make them also the pi's official box": Pi's own custom-message box, like [compaction]. */
export const renderInjection: MessageRenderer = (message, { expanded, outputPad, keyText }, theme) => {
	const mark = (message.details as { inject?: { kind?: string; summary?: string } } | undefined)?.inject;
	const kind = mark?.kind ?? "context", summary = mark?.summary ?? "", text = typeof message.content === "string" ? message.content : "";
	const box = new Box(outputPad ?? 1, 1, (t: string) => theme.bg("customMessageBg", t));
	box.addChild(new Text(theme.fg("customMessageLabel", `\x1b[1m[${kind}]\x1b[22m`), 0, 0));
	box.addChild(new Spacer(1));
	box.addChild(new Text(expanded ? theme.fg("customMessageText", `${summary}\n\n${text}`)
		: theme.fg("customMessageText", `${summary} (`) + theme.fg("dim", keyText?.("app.tools.expand") ?? "ctrl+o") + theme.fg("customMessageText", " to expand)"), 0, 0));
	return box;
};

export const injectionMessage = (customType: string, { text, details, kind, summary, passive }: Injection) =>
	({ customType, content: text, display: true as const, details: { ...details, inject: { kind, summary, ...(passive ? { passive: true } : {}) } } });

/** Registers the renderer for `customType` and returns its sender; `send` defaults to pi.sendMessage. */
export function injection(pi: ExtensionAPI, customType: string, send?: ExtensionAPI["sendMessage"]) {
	registerRenderer(pi, customType, renderInjection);
	return (input: Injection, options?: Parameters<ExtensionAPI["sendMessage"]>[1]) => (send ?? pi.sendMessage.bind(pi))(injectionMessage(customType, input), options);
}
