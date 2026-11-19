// Account plugin: model routing (chain.ts) and per-turn token usage (turns.ts), one Pi extension.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import chain from "./chain.ts";
import turns from "./turns.ts";

export default function account(pi: ExtensionAPI) {
	chain(pi);
	turns(pi);
}
