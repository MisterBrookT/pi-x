// @area ui-mac @speed commit
// brook 12-20 (via desk): "merge the TUI footer's 2 lines into ONE line. Left: cwd (branch) plus the compact context and
// stats. Right: model thinking (keep the provider in parentheses only if it fits). On narrow widths, truncate and drop
// gracefully in a fixed priority instead of wrapping to 2 lines: keep the model, then the context %, then the cwd
// (shortened from the left with …), then the branch, then the other stats. Never exceed the width."
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "foot-one-"));
Object.assign(process.env, { HOME: home, PHI_HOME: join(home, ".phi") });
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const footer = await jiti.import("../../plugins/footer/index.ts", { default: true });
const { visibleWidth } = await import("@earendil-works/pi-tui");

async function mac(t, statuses = new Map([["phi-health", "☾"]])) {
	const handlers = new Map();
	const pi = { events: { on() {}, emit() {} }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	let fac;
	const usage = { input: 120000, output: 3000, cacheRead: 900000, cacheWrite: 2000, cost: { total: 0 } };
	const entries = [{ type: "message", id: "a", message: { role: "assistant", usage, content: [] } }];
	const ctx = { hasUI: true, cwd: join(home, "workspace/tools/phi-personal"), thinkingLevel: "high", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => "a", getEntries: () => entries, getBranch: () => entries }, ui: { setFooter: (f) => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "phi-google", id: "gemini-4-neon", name: "gemini-4-neon", reasoning: true, contextWindow: 400000 }, getContextUsage: () => ({ tokens: 64000, contextWindow: 400000, percent: 16 }) };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	// a colouring theme, so widths are checked ANSI-safe
	const f = fac({ requestRender() {} }, { fg: (_c, s) => `\x1b[2m${s}\x1b[22m` }, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => "pp-footer-one-line" });
	t.after(() => f.dispose());
	return (w) => f.render(w);
}
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

for (const w of [200, 160, 120, 80, 60, 40, 30]) test(`one footer line at ${w} columns, never wider, the model always shown`, async (t) => {
	const lines = (await mac(t))(w);
	assert.equal(lines.length, 1, JSON.stringify(lines));
	assert.ok(visibleWidth(lines[0]) <= w, `${visibleWidth(lines[0])} > ${w}: ${plain(lines[0])}`);
	assert.match(plain(lines[0]), /gemini-4-neon high\s*$/);
});

test("wide: everything on one line, provider in parentheses, notices beside the stats", async (t) => {
	const l = plain((await mac(t))(200)[0]);
	assert.match(l, /^~\/workspace\/tools\/phi-personal \(pp-footer-one-line\) /);
	assert.match(l, /CH +\d/); assert.match(l, /16\.0%\/400k/); assert.match(l, /☾/);
	assert.match(l, /\(phi-google\) gemini-4-neon high$/);
});

test("drop order as width shrinks: provider, notices, stats, branch, cwd (… from the left), context, model last", async (t) => {
	const r = await mac(t);
	const at = (w) => plain(r(w)[0]);
	const seen = { provider: 0, stats: 0, branch: 0, cwd: 0, context: 0, model: 0 };
	for (let w = 200; w >= 10; w--) {
		const l = at(w);
		for (const [k, re] of Object.entries({ provider: /\(phi-google\)/, stats: /CH/, branch: /pp-footer-one-line/, cwd: /phi-personal/, context: /16\.0%/, model: /gemini-4-neon/ })) if (re.test(l)) seen[k] = w;
	}
	// the smallest width at which each piece still shows: later-dropped pieces survive to narrower widths
	assert.ok(seen.provider > seen.stats && seen.stats > seen.branch && seen.branch >= seen.cwd && seen.cwd > seen.context && seen.context > seen.model, JSON.stringify(seen));
	assert.match(at(60), /^…[^ ]*phi-personal +16\.0%\/400k +gemini-4-neon high$|^~\/workspace\/tools\/phi-personal +16\.0%\/400k +gemini-4-neon high$/, at(60));
	assert.match(at(40), /^…\S+ +16\.0%\/400k +gemini-4-neon high$/, at(40));
});
