// @area ui-mac @speed commit
// brook 2026-12-22 (task standalone-ui): "decouple UI plugins from Phi for Pi standalone. Use Pi native behavior and
// optional lazy host via shared/host-services.ts; no dropped features." The footer and the status row work in plain Pi
// (no Phi app): Pi's own model, tokens, context and git branch; the strip row counts the open questions.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import footer from "../../plugins/footer/index.ts";
import { trackQuestion } from "../../plugins/shared/open-questions.ts";
import { footerNotices, statusRowText } from "../../plugins/footer/status-text.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";
const strip = s => s.replace(/\x1b\[[0-9;]*m/g, "");

test("Pi loads the footer without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-footer-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/footer/index.ts")] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
});

test("no host: status wording puts waits and jobs above the input and health in the footer", () => {
	const statuses = new Map([["phi-background", "1 job running, look 21:44"], ["phi-health", "Working late"], ["phi-sessions", "Waiting on research"]]);
	assert.equal(statusRowText(statuses), "Waiting on research, 1 background job running, next check 21:44");
	assert.equal(footerNotices(statuses), "Working late");
	assert.equal(statusRowText(new Map()), undefined);
});

async function plain(t, statuses = new Map()) {
	const handlers = new Map(), events = createEventBus();
	footer({ events, on: (n, f) => handlers.set(n, [...(handlers.get(n) ?? []), f]), registerCommand() {}, registerShortcut() {}, registerTool() {}, registerFlag() {}, getFlag() {}, appendEntry() {}, sendMessage() {} });
	let bar, row;
	const usage = { input: 1500, output: 300, cacheRead: 9000, cacheWrite: 0, cost: { total: 0.5 } };
	const entries = [{ type: "message", id: "a", message: { role: "assistant", usage, timestamp: 1, content: [] } }];
	const ctx = { hasUI: true, cwd: "/tmp/demo", thinkingLevel: "high",
		sessionManager: { getSessionId: () => "s", getSessionFile: () => undefined, getLeafId: () => "a", getEntries: () => entries, getBranch: () => entries },
		ui: { setFooter: f => { bar = f; }, setWidget: (k, f) => { if (k === "phi-status") row = f; }, setStatus() {}, setWorkingMessage() {} },
		model: { provider: "anthropic", id: "claude-opus", name: "Opus", reasoning: true, contextWindow: 200000 }, getContextUsage: () => ({ tokens: 10000, contextWindow: 200000, percent: 5 }) };
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	const theme = { fg: (_c, s) => s };
	const f = bar({ requestRender() {} }, theme, { getExtensionStatuses: () => statuses, onBranchChange: () => () => {}, getGitBranch: () => "main" });
	const r = row({ requestRender() {} }, theme);
	t.after(() => { f.dispose(); r.dispose?.(); });
	return { footer: () => strip(f.render(120).join("\n")), row: () => strip(r.render(120).join("\n")), events, ctx };
}

test("no host: the footer shows Pi's own folder, branch, tokens, context, model and thinking level", async t => {
	const { footer: line } = await plain(t);
	const text = line();
	assert.match(text, /\/tmp\/demo \(main\)/);
	assert.match(text, /↑1\.5k ↓300/);
	assert.match(text, /5\.0%\/200k/);
	assert.match(text, /claude-opus high\s*$/);
	assert.doesNotMatch(text, /fast|Auto/);
});

test("no host: the strip row counts open questions and shows the waits", async t => {
	const h = await plain(t, new Map([["phi-sessions", "Waiting on research"]]));
	assert.match(h.row(), /waiting on research/);
	const close = trackQuestion({ id: "q1", session: "s", question: "Ship?", options: [], answer() {}, cancel() {} });
	t.after(close);
	assert.match(h.row(), /1 question\s+waiting on research/);
	close();
	assert.doesNotMatch(h.row(), /question/);
});
