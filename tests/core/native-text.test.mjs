// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/native-text.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-14 (AI-slop rescan): "match native pi exactly". Every row Phi draws on the Mac and the phone has no "·"
// separator and no "click to ..." hint; every collapsed thing says Pi's "... (N more lines, ctrl+o to expand)". Upstream
// pi-subagents rows (tool results, messages, widgets, the open subagent view) pass through core/native-text.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nativeLine, nativeComponent } from "../../plugins/core/native-text.ts";

const SLOP = /·|click to|x to expand|rows hidden|lines hidden/;



test("snapshot scan: Phi's own drawn strings (TUI and phone) carry no '·' or 'click to'", () => {
	const files = ["plugins/remote/web/core/js/09-chat.ts", "plugins/remote/web/core/js/09c-chat-lines.ts", "plugins/core/subagent-line.ts", "plugins/subagents/subagent-widget.ts", "plugins/background/index.ts", "plugins/footer/status-text.ts"];
	for (const f of files) {
		const strings = [...readFileSync(new URL(`../../${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "").matchAll(/(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)].map(m => m[2]);
		for (const s of strings) assert.doesNotMatch(s, /·|click to|Ctrl\+O to/, `${f}: ${s}`);
	}
});


