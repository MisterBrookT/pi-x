// @area tools @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": moved from phi with the tool plugins it loads.
// brook 2026-12-10 (invariants report, gap #6): "Every tool and message type has a renderer: a table test over the tool
// inventory." Every tool a Phi plugin registers is loaded here (all plugins/*/index.ts on a fake Pi) and drawn through
// the same path as the Mac and the phone (core/tool-summary.ts then core/shown-renderers.ts):
//  T1 for every tool x state (streaming call, done, error, aborted) the row has output text and never throws, and a
//     finished row reads the same collapsed text as the phone (remoteMessages);
//  T2 for any argument shape (missing, huge, wrong types) the call renderer never throws;
//  M1 every message type a plugin shows (display: true) has a recorded renderer or is listed as Pi's default box below.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { check, fc } from "../helpers/props.mjs";
Object.assign(process.env, { PHI_HOME: mkdtempSync(join(tmpdir(), "phi-renderers-")), PHI_REMOTE_AUTOSTART: "0", PHI_CHAT_OFF: "1" });
initTheme();
const root = new URL("../../", import.meta.url).pathname, j = createJiti(import.meta.url);
const { recordToolRenderers, shownTool } = await j.import(join(root, "plugins/core/shown-renderers.ts"));
const { toolSummaryRenderer } = await j.import(join(root, "plugins/core/tool-summary.ts"));
const { remoteMessages } = await j.import(join(root, "plugins/remote/session/remote-state.ts"));

const tools = new Map(), messageTypes = new Set();
const fakePi = new Proxy({ events: { on() { return () => {}; }, emit() {} }, registerTool: t => tools.set(t.name, t), registerMessageRenderer: t => messageTypes.add(t) }, { get: (o, k) => k in o ? o[k] : () => {} });
// The installed package's extensions (package.json pi.extensions) answer to plain Pi; the host's own plugins (remote, core) come with the Phi app.
const installed = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).pi.extensions.map(f => f.split("/")[2]);
const plugins = readdirSync(join(root, "plugins")).filter(p => existsSync(join(root, "plugins", p, "index.ts")));
for (const p of plugins.filter(p => installed.includes(p))) await (await j.import(join(root, "plugins", p, "index.ts"))).default(fakePi);
for (const [name, t] of tools) recordToolRenderers(name, () => toolSummaryRenderer(name, () => t));

const out = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n");
const STATES = {
	done: { content: [{ type: "text", text: out }] },
	error: { content: [{ type: "text", text: "Error: boom" }], isError: true },
	aborted: { content: [{ type: "text", text: "Operation aborted" }], isError: true },
	empty: { content: [] },
};

test("the inventory is loaded (a plugin that stops registering its tools shows up here)", () => {
	for (const name of ["question", "update_plan", "web_search", "fetch_content", "job", "check"])
		assert.ok(tools.has(name), name);
});

for (const [name] of tools) test(`T1 ${name}: every state draws a row, Mac and phone alike`, () => {
	const streaming = shownTool(name, `s-${name}`, {});
	assert.ok(streaming && typeof streaming === "object");
	for (const [state, result] of Object.entries(STATES)) {
		const id = `${state}-${name}`, s = shownTool(name, id, {}, result);
		if (state !== "empty") assert.ok(s.preview?.trim(), `${name} ${state}: no collapsed text`);
		if (state === "aborted") assert.match(s.preview, /aborted/);
		const [m] = remoteMessages([
			{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id, name, arguments: {} }] },
			{ role: "toolResult", toolCallId: id, ...result },
		]);
		assert.equal(m.tools[0].preview, (s.preview ?? m.tools[0].preview), `${name} ${state}: phone and Mac differ`);
	}
});

test("T2 any argument shape: the call line renders and never throws", () => {
	const KEYS = ["action", "message", "to", "queries", "url", "script", "code", "command", "question", "plan", "tasks", "explanation", "id", "questions"];
	const value = fc.oneof(fc.string({ maxLength: 3000 }), fc.integer(), fc.constant(null), fc.array(fc.string(), { maxLength: 5 }), fc.dictionary(fc.string({ maxLength: 8 }), fc.string({ maxLength: 50 })));
	const args = fc.oneof(fc.constant({}), fc.dictionary(fc.constantFrom(...KEYS), value));
	const draws = (name, a) => {
		// The renderer itself, not shownTool (which hides a throw as "no call line").
		const r = toolSummaryRenderer(name, () => tools.get(name));
		if (!r?.renderCall) return;
		const theme = { fg: (_c, x) => x, bg: (_c, x) => x, bold: x => x, italic: x => x, underline: x => x, strikethrough: x => x, inverse: x => x };
		const lines = r.renderCall(a, theme, { args: a, state: {}, invalidate() {}, isError: false, expanded: false, argsComplete: true, isPartial: true, cwd: "" }).render(80);
		assert.ok(Array.isArray(lines));
	};
	// JSON can hold an object that has no text form; the random cases found it only on some nights (2026-12-26).
	const odd = JSON.parse('{"toString":1,"valueOf":1}');
	for (const name of tools.keys()) for (const key of KEYS) for (const v of [odd, [odd], [{ header: odd, question: odd }]]) draws(name, { [key]: v });
	check(fc.property(fc.constantFrom(...tools.keys()), args, draws), 400);
});

// Types drawn with Pi's default box ("[type]" then the content) on purpose (brook 12-04: no renderer = Pi's default).
const PI_DEFAULT = new Set(["phi-account", "phi-background", "phi-reload-resume", "phi-context", "phi-remote-command", "phi-note", "phi-resume"]);
test("M1 every shown message type has a renderer or is a listed Pi-default type", () => {
	const shown = new Set(), files = plugins.flatMap(p => readdirSync(join(root, "plugins", p), { recursive: true }).filter(f => /\.ts$/.test(f) && !/\.d\.ts$|backend\//.test(f)).map(f => join(root, "plugins", p, f)));
	// A constant is resolved in its own file first (several plugins name theirs MSG), then anywhere (imported ones).
	const constsOf = src => Object.fromEntries([...src.matchAll(/const ([A-Z_]+) = "([a-z0-9-]+)"/g)].map(m => [m[1], m[2]]));
	const all = Object.assign({}, ...files.map(f => constsOf(readFileSync(f, "utf8"))));
	for (const f of files) { const src = readFileSync(f, "utf8"), own = constsOf(src);
		for (const [, raw] of src.matchAll(/customType: *("[a-z0-9-]+"|[A-Z_]+)[^\n]{0,600}?display: *true/g)) shown.add(raw.startsWith('"') ? raw.slice(1, -1) : own[raw] ?? all[raw]); }
	shown.delete(undefined);
	assert.ok(shown.size >= 4, `found ${shown.size}`);
	const missing = [...shown].filter(t => !messageTypes.has(t) && !PI_DEFAULT.has(t));
	assert.deepEqual(missing, [], "shown with no renderer and not listed as Pi's default");
	for (const t of PI_DEFAULT) assert.equal(messageTypes.has(t), false, `${t} has a renderer now: drop it from PI_DEFAULT`);
});
