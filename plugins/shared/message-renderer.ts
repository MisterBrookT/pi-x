import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { hostServices } from "./host-services.ts";

export function registerRenderer(pi: ExtensionAPI, ...args: Parameters<ExtensionAPI["registerMessageRenderer"]>): void {
	const register = hostServices(pi).registerMessageRenderer;
	if (register) register(pi, ...args);
	else pi.registerMessageRenderer(...args);
}
