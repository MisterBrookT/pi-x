import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostServices } from "./host-services.ts";

export function injection(pi: ExtensionAPI, customType: string, send?: ExtensionAPI["sendMessage"]) {
	let overlay: ReturnType<NonNullable<ReturnType<typeof hostServices>["injector"]>> | undefined;
	return (input: { kind: string; summary: string; text: string; passive?: boolean; details?: Record<string, unknown> }, options?: Parameters<ExtensionAPI["sendMessage"]>[1]) => {
		overlay ??= hostServices(pi).injector?.(pi, customType, send);
		if (overlay) return overlay(input, options);
		const { text, details, ...inject } = input;
		return (send ?? pi.sendMessage.bind(pi))({ customType, content: text, display: true, details: { ...details, inject } }, options);
	};
}
