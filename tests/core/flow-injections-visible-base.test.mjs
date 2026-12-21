// @area job/subagents @speed pr
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-09 "transparency": everything Phi injects into a session's context is also visible to brook in the transcript,
// on Mac, iPad and iPhone. One code path (plugins/core/inject.ts) sends it, and that path always renders: Pi's "[kind]"
// box with the summary, expanding to the full text (Mac: ctrl+o; phone: the same text as a message block, tap).
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { hostEvents } from "../helpers/host-events.mjs";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { injector, injectionMessage, renderInjection } from "../../plugins/core/inject.ts";
import { createStateReminder } from "../../plugins/todo/state-reminder.ts";
import registerBackground from "../../plugins/job/index.ts";
import { createJiti } from "jiti";
const { visibleSubagentSend } = await createJiti(import.meta.url).import("../../plugins/subagents/index.ts");
import { remoteMessages } from "../../plugins/remote/session/remote-state.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts";

const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: s => s };
const fakePi = () => {
	const sent = [], renderers = new Map(), handlers = new Map();
	return { sent, renderers, handlers, pi: {
		events: hostEvents(), on: (n, h) => handlers.set(n, h), registerTool() {}, registerCommand() {},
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

test("todo reminder (\"Plan unchanged for 3 working turns\") is a visible muted row on the Mac", () => {
	for (const [type, kind, text, summary] of [
		["phi-todo-state", "todo reminder", "[CURRENT TODO STATE]\nPlan unchanged for 3 working turns.\n[active] #1 x", "plan unchanged 3 turns"],
	]) {
		const { pi, sent, renderers } = fakePi();
		createStateReminder(pi, type, kind).publish(text, summary, true);
		visible(sent[0].m);
		assert.equal(sent[0].m.content, text, "the model still reads the full text");
		const row = macRow(renderers, sent[0].m);
		assert.equal(row.shut, `${kind}: ${summary}`);
		assert.match(row.open, /\[CURRENT /);
	}
});

// brook 11-18: no per-request background status at all; quiet checks still go through the one clock.
test("background: quiet checks go through the one check clock; running work adds no status row", () => {
	const { pi, sent, handlers } = fakePi();
	registerBackground(pi);
	const ctx = { sessionManager: { getSessionId: () => "s", getBranch: () => [], getEntries: () => [] }, hasUI: false, ui: { setStatus() {}, notify() {} } };
	handlers.get("session_start")?.({}, ctx);
	pi.events.emit("subagent:async-started", { id: "r1", sessionId: "s", mode: "single", agents: ["worker"] });
	assert.match(readFileSync(new URL("../../plugins/job/index.ts", import.meta.url), "utf8"), /sharedClock\(pi/);
	assert.equal(handlers.get("context")({ messages: [{ role: "user", content: "go" }] }), undefined);
	assert.equal(sent.length, 0);
});

test("subagent completion that upstream hides (display:false) becomes a visible injection row", () => {
	const got = [];
	const send = visibleSubagentSend((m, o) => got.push(m));
	send({ customType: "subagent-notify", content: "Background task completed: **worker**\n\nall done", display: false }, { triggerTurn: true });
	visible(got[0]);
	// brook 11-17: Pi's own custom-message box, "[kind]" label then the summary, like [compaction].
	const rows = renderInjection(got[0], { expanded: false }, theme).render(200).map(r => r.replace(/\x1b\[[0-9;]*m/g, "").trim()).filter(Boolean);
	assert.deepEqual(rows, ["[subagent]", "Background task completed: worker (ctrl+o to expand)"]);
	send({ customType: "subagent-notify", content: "Background task failed: **worker**", display: true });
	assert.equal(got[1].details, undefined, "already-visible notices keep their own card");
});

test("source scan: no plugin sends hidden context or Phi text as brook's own message outside inject.ts", () => {
	const files = [], walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.ts$/.test(f) && !/remote-web|vendor/.test(f)) files.push(p); } };
	walk(new URL("../../plugins", import.meta.url).pathname);
	const bad = [];
	for (const p of files) {
		if (p.endsWith("core/inject.ts")) continue;
		const src = readFileSync(p, "utf8");
		// No hidden message objects handed to Pi (brook 11-18 dropped the last one, the per-request background status).
		for (const m of src.matchAll(/display:\s*false/g)) {
			bad.push(`${p}: display:false`);
		}
		for (const m of src.matchAll(/sendUserMessage\(([^)]{0,120})/g)) if (/\[(CURRENT|4u:)/.test(m[1])) bad.push(`${p}: Phi text as a user message`);
		for (const m of src.matchAll(/sendMessage\(\{[^}]{0,300}/g)) if (/\[CURRENT /.test(m[0])) bad.push(`${p}: state text outside inject`);
	}
	const reminder = readFileSync(new URL("../../plugins/todo/state-reminder.ts", import.meta.url), "utf8");
	assert.doesNotMatch(reminder, /pi\.sendMessage/, "state reminders send through inject");
	assert.deepEqual(bad, []);
});

// brook 12-04: on the phone an injection is the same block as every custom message: Pi's "[kind]" box text, full on tap.
test("phone mapping: an injection is one message block, \"[kind]\" and summary collapsed, the full text expanded", () => {
	initTheme();
	injector(fakePi().pi, "phi-todo-state");
	const [m] = remoteMessages([{ role: "custom", timestamp: 1, ...injectionMessage("phi-todo-state", { kind: "todo reminder", summary: "plan unchanged 3 turns", text: "[CURRENT TODO STATE]\nPlan unchanged" }) }]);
	assert.equal(m.html, undefined, "no <details class=inject> line");
	assert.match(m.block.preview, /^\[todo reminder\]\n\nplan unchanged 3 turns/);
	assert.match(m.block.full, /\[CURRENT TODO STATE\]\nPlan unchanged/);
});
