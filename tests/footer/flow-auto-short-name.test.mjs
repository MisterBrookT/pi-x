// @area ui-mac @speed commit
// brook 12-21 (via tools): the footer reads "Auto: Fable 5.2" / "Auto: Neon" for the model Auto routes to, not the
// registry's "Claude Fable 5.2 (phi)". Short names in the footer only; no registry renames (/model keeps the full names).
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = mkdtempSync(join(tmpdir(), "foot-auto-"));
Object.assign(process.env, { HOME: home, PHI_HOME: join(home, ".phi") });
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url);
const footer = await jiti.import("../../plugins/footer/index.ts", { default: true });
const { shortName } = await jiti.import("../../plugins/footer/short-name.ts");
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, "");

async function autoFooter(t, routed, thinking) {
	const handlers = new Map(), bus = new Map();
	const pi = { events: { on: (n, f) => bus.set(n, f), emit: (n, d) => bus.get(n)?.(d) }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	// chain.ts answers this query with the model Auto routes to.
	pi.events.on("phi:auto-model:query", q => { q.model = routed; if (thinking) q.thinking = thinking; });
	let fac;
	const entries = [];
	const ctx = { hasUI: true, cwd: home, thinkingLevel: "medium", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => entries, getBranch: () => entries }, ui: { setFooter: f => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "phi-auto", id: "auto", name: "Auto", reasoning: true, contextWindow: 400000 }, getContextUsage: () => ({ tokens: 0, contextWindow: 400000, percent: 0 }) };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	const f = fac({ requestRender() {} }, { fg: (_c, s) => s }, { getExtensionStatuses: () => new Map(), onBranchChange: () => () => {}, getGitBranch: () => undefined });
	t.after(() => f.dispose());
	return strip(f.render(200).join("\n"));
}

test("footer: Auto on Fable reads 'Auto: Fable 5.2', on Neon 'Auto: Neon'", async t => {
	assert.match(await autoFooter(t, { provider: "phi-anthropic", id: "claude-fable-5-2", name: "Claude Fable 5.2 (phi)" }), /Auto: Fable 5\.2, medium/);
	assert.match(await autoFooter(t, { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini Neon" }), /Auto: Neon, medium/);
});

// brook 12-21 (tools): "footer 'Auto: Neon' at high then 'Auto: Fable 5.2' at medium": the routed entry's own level.
// #150: chain.ts answers it from the session's role list (no auto key), on the same query.
test("footer: Auto shows the routed entry's role level, else the session's", async t => {
	assert.match(await autoFooter(t, { provider: "antigravity-acp", id: "gemini-4-neon", name: "Gemini Neon" }, "high"), /Auto: Neon, high/);
	assert.match(await autoFooter(t, { provider: "phi-anthropic", id: "claude-fable-5-2", name: "Claude Fable 5.2 (phi)" }), /Auto: Fable 5\.2, medium/);
});

test("short names: vendor word and '(phi)' dropped; GPT models read name then version", () => {
	assert.equal(shortName("Claude Fable 5.2 (phi)"), "Fable 5.2");
	assert.equal(shortName("Claude Opus 5.5 (phi)"), "Opus 5.5");
	assert.equal(shortName("Gemini Neon"), "Neon");
	assert.equal(shortName("GPT-6.3 Astra (phi)"), "Astra 6.3");
	assert.equal(shortName("gpt-6.3-astra"), "gpt-6.3-astra", "an id with no display name stays as is");
});

// #151: idle, Auto's route moves (account/chain.ts says phi:auto-model:changed): the footer asks for a repaint and names the new model.
test("footer: a route change while idle repaints with the new model, no turn", async t => {
	const handlers = new Map(), bus = new Map();
	const pi = { events: { on: (n, f) => bus.set(n, f), emit: (n, d) => bus.get(n)?.(d) }, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} };
	withPhiHost(pi); footer(pi);
	let routed = { provider: "phi-anthropic", id: "claude-fable-5-2", name: "Claude Fable 5.2 (phi)" }, paints = 0, fac;
	pi.events.on("phi:auto-model:query", q => { q.model = routed; });
	const ctx = { hasUI: true, cwd: home, thinkingLevel: "medium", sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => null, getEntries: () => [], getBranch: () => [] }, ui: { setFooter: f => { fac = f; }, setWidget() {}, setStatus() {}, setWorkingMessage() {} }, model: { provider: "phi-auto", id: "auto", name: "Auto", reasoning: true, contextWindow: 200000 } };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	const f = fac({ requestRender() { paints++; } }, { fg: (_c, s) => s }, { getExtensionStatuses: () => new Map(), onBranchChange: () => () => {}, getGitBranch: () => undefined });
	t.after(() => f.dispose());
	assert.match(strip(f.render(200).join("\n")), /Auto: Fable 5\.2/);
	routed = { provider: "phi-codex", id: "gpt-6.2-sol", name: "GPT-6.2 Sol (phi)" };
	const was = paints;
	pi.events.emit("phi:auto-model:changed", { model: routed });
	assert.ok(paints > was, "a repaint is asked for");
	assert.match(strip(f.render(200).join("\n")), /Auto: Sol 6\.2/);
});
