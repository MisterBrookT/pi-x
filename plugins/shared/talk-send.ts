// pi.sendMessage behind talk mode. talkSend's queue holds content as unknown; pi.sendMessage takes a string or a list of
// text and image parts, so the content is narrowed back here (every caller sends one of those two).
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostServices } from "./host-services.ts";

type Message = Parameters<ExtensionAPI["sendMessage"]>[0];
type Options = Parameters<ExtensionAPI["sendMessage"]>[1];
const content = (c: unknown): Message["content"] => typeof c === "string" ? c : Array.isArray(c) ? c : String(c ?? "");

/** talkSend bound to this pi: sends now, or queues while talk mode is on. */
export const talkVia = (pi: Pick<ExtensionAPI, "sendMessage" | "events">) => (m: Message, o?: Options) => {
	const services = hostServices(pi);
	try {
		if (!services.talkSend) return pi.sendMessage(m, o);
		return services.talkSend((x, opts) => pi.sendMessage({ customType: x.customType, content: content(x.content), display: x.display === true, details: x.details }, opts), m, o);
	} catch (error) {
		(services.reportCallbackError ?? console.error)(error);
	}
};
