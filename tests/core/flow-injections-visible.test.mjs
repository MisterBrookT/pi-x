// @area background/subagents @speed pr
// brook 11-09 "transparency": everything Phi injects into a session's context is also visible to brook in the transcript,
// on Mac, iPad and iPhone. One code path (plugins/core/inject.ts) sends it, and that path always renders: Pi's "[kind]"
// box with the summary, expanding to the full text (Mac: ctrl+o; phone: the same text as a message block, tap).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { injector, injectionMessage, renderInjection } from "../../plugins/core/inject.ts";
import { FORYOU_INPUT } from "../../plugins/foryou/message-kind.ts";
import { createStateReminder } from "../../plugins/todo/state-reminder.ts";
import registerBackground from "../../plugins/background/index.ts";
import { createJiti } from "jiti";
const { visibleSubagentSend } = await createJiti(import.meta.url).import("../../plugins/subagents/index.ts");
import { remoteMessages } from "../../plugins/remote/session/remote-state.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s };
const fakePi = () => {
	const sent = [], renderers = new Map(), handlers = new Map();
	return { sent, renderers, handlers, pi: {
		events: createEventBus(), on: (n, h) => handlers.set(n, h), registerTool() {}, registerCommand() {},
		registerMessageRenderer: (k, f) => renderers.set(k, f), sendMessage: (m, o) => sent.push({ m, o }), getActiveTools: () => [],
	} };
};
/** The Mac row of a sent message: its registered renderer, collapsed and expanded. */
const macRow = (renderers, m) => {
	const r = renderers.get(m.customType);
	assert.ok(r, `${m.customType} has a Mac renderer`);
	// Pi's box (brook 11-17): "[kind]" label row, then the text; read back as "kind: summary" for the checks below.
	const rows = (o) => r(m, o, theme).render(200).map(x => x.replace(/\x1b\[[0-9;]*m/g, "").trim()).filter(Boolean);
	const flat = (o) => { const [label, ...rest] = rows(o); const k = /^\[(.*)\]$/.exec(label ?? ""); return k ? `${k[1]}: ${rest.join("\n").replace(/ \(ctrl\+o to expand\)$/, "")}` : [label, ...rest].join("\n"); };
	return { shut: flat({ expanded: false }), open: flat({ expanded: true }) };
};
const visible = (m) => { assert.equal(m.display, true, `${m.customType} is visible`); assert.ok(m.details?.inject, `${m.customType} is marked as an injection`); };


test("chat wake, 4u input: sent through inject with a Mac row", () => {
	for (const [file, call] of [["chat/index.ts", /injectCheck\(\{ kind: "chat wake"/], ["remote/index.ts", /injectKind\(content, /]]) {
		assert.match(readFileSync(new URL(`../../plugins/${file}`, import.meta.url), "utf8"), call, file);
	}
	const { pi, sent, renderers } = fakePi();
	injector(pi, FORYOU_INPUT)({ kind: "4u", summary: "New messages, WeChat, 2 marked", text: "[4u: new messages, 2026-11-09 10:00]\n### WeChat\nhi" });
	visible(sent[0].m);
	assert.equal(macRow(renderers, sent[0].m).shut, "4u: New messages, WeChat, 2 marked");
});