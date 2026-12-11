/**
 * Every shortcut around the input, in one place (brook 11-09: "subagent and 4u shortcuts collide, both use the
 * down arrow"). Each key does exactly one thing per context; tests/core/flow-decisions.test.mjs fails on any duplicate.
 * Contexts: "global" works any time in a session; "empty-input" only when the input is empty and has the keyboard.
 * A plugin adds its own keys with registerKeys (brook 12-10, repo split: the base names no personal plugin).
 */
type KeyContext = "global" | "empty-input";
export interface KeyBinding { key: string; context: KeyContext; owner: string; does: string }

export const KEYMAP: KeyBinding[] = [
	{ key: "left", context: "empty-input", owner: "pi-subagents", does: "select the subagent line" },
	{ key: "ctrl+alt+f", context: "global", owner: "pi-subagents", does: "open the subagent fleet inspector" },
	{ key: "alt+e", context: "global", owner: "context", does: "export the system prompt" },
	{ key: "alt+h", context: "global", owner: "context", does: "open the full context as HTML" },
];
/** A plugin's own keys (a /reload replaces them: same key and context). */
export function registerKeys(list: KeyBinding[]): void {
	for (const k of list) { const i = KEYMAP.findIndex(x => x.key === k.key && x.context === k.context && x.owner === k.owner); if (i >= 0) KEYMAP[i] = k; else KEYMAP.push(k); }
}
