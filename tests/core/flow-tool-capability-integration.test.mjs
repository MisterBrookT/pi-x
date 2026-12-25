// @area tools @speed pr
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/flow-tool-capability-integration.test.mjs with the plugins they test.
// @passes-on-base only drops the removed get_search_content name from a fixture list
import { settingsFor } from "../helpers/tool-settings.mjs";
/**
 * Both extensions share file-backed settings across independent sessions.
 * Real SessionManager branches verify conversation navigation cannot rewind
 * preferences, while panel-open and turn hooks correct upstream reactivation.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager, createEventBus } from "@earendil-works/pi-coding-agent";
import registerCapabilities from "../../plugins/core/capabilities.ts";
import registerTool from "../../plugins/core/tool.ts";

const ALL = [
	"read", "bash", "update_plan", "question", "lsp_diagnostics", "lsp_fix",
	"web_search", "source_check", "fetch_content",
	"subagent", "subagent_supervisor",
	"computer", "find_roots", "observe_ui", "act_ui", "launch_browser", "evaluate_browser",
	"mcp__excalidraw", "tool_search",
];

const describe = (name) => ({
	name,
	description: name === "computer" ? "x".repeat(3000) : "d",
	parameters: { type: "object" },
	sourceInfo: { source: "builtin", path: `<builtin:${name}>` },
});

/**
 * Both extensions over one tool set, loaded in the order package.json declares:
 * capabilities first to seed defaults, /tool last so an explicit choice wins.
 */
const harness = ({ all = ALL, active = ["read", "bash"], sessionManager = SessionManager.inMemory(), settings = settingsFor(sessionManager) } = {}) => {
	let activeTools = [...active];
	const handlers = { session_start: [], before_agent_start: [], session_tree: [], tool_result: [], tool_call: [] };
	const commands = new Map();
	const registered = new Map();
	const pi = {
		events: createEventBus(),
		registerTool: tool => registered.set(tool.name, tool),
		getAllTools: () => [...all.map(describe), ...registered.values()],
		getActiveTools: () => [...activeTools],
		setActiveTools: (names) => { activeTools = [...names]; },
		registerCommand: (name, value) => commands.set(name, value),
		on: (event, handler) => handlers[event]?.push(handler),
		appendEntry: (customType, data) => sessionManager.appendCustomEntry(customType, data),
	};
	registerCapabilities(pi, settings);
	registerTool(pi, settings);

	const notices = [];
	const ctx = {
		mode: "print",
		sessionManager,
		ui: { notify: (message, level) => notices.push({ message, level }), custom: async () => {} },
	};
	const fire = (event) => { for (const handler of handlers[event]) handler({}, ctx); };
	return {
		pi,
		ctx,
		settings,
		notices,
		/** What Pi's native tool_search does on a match: activate it, then report `details.loaded`. */
		discover: (name) => {
			activeTools = [...activeTools, name];
			const event = { type: "tool_result", toolName: "tool_search", toolCallId: "search", input: { query: name }, content: [], details: { loaded: [name] }, isError: false };
			return handlers.tool_result.map(handler => handler(event, ctx)).find(Boolean) ?? event;
		},
		sessionManager,
		active: () => activeTools,
		setActive: (names) => { activeTools = [...names]; },
		start: () => fire("session_start"),
		turn: () => fire("before_agent_start"),
		navigate: () => fire("session_tree"),
		tool: (args) => commands.get("tool").handler(args, ctx),
		completions: (prefix) => commands.get("tool").getArgumentCompletions(prefix),
		commandNames: () => [...commands.keys()].sort(),
	};
};

// OVER-TESTS.md row 10 (2026-12-25): was regexes over phi's source in flow-package.test.mjs.
test("tool on/off lives in /tool alone: no command per capability", () => {
	assert.deepEqual(harness().commandNames(), ["tool"]);
});

// brook 11-10: /fast moved under /tool. `/tool fast on|off|status` runs fast mode's actions, keeps the saved
// preference, refuses providers without fast mode, and still warns when a selected model cannot use it.
test("/tool fast on, off and status drive fast mode and its saved preference", async () => {
	const { mkdtempSync, readFileSync, mkdirSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const home = mkdtempSync(`${tmpdir()}/phi-fast-`), oldHome = process.env.PHI_HOME;
	process.env.PHI_HOME = home; // brook 11-20: the /fast choice is phi.db kv "fast"
	const { kvGet } = await import("../../plugins/shared/phidb.ts");
	try {
		const { default: fastMode } = await import(`../../plugins/fast-mode/index.ts?home=${Date.now()}`);
		const { isFastModeEnabled, setFastModeEnabled } = await import("../../plugins/shared/fast-mode.ts");
		const { host } = await import("../../plugins/fast-mode/host.ts");
		const h = harness();
		h.pi.events.on("phi:host:fast-mode", part => Object.assign(part, host())); // the Phi app answers like this (plugins/fast-mode/host.ts)
		const on = {};
		fastMode({ ...h.pi, on: (event, handler) => { on[event] = handler; } });
		const saved = () => kvGet("fast", false, home); // brook 12-06: a plain boolean
		h.ctx.model = { provider: "anthropic", api: "anthropic-messages", id: "claude-opus-4-8" };
		await h.tool("fast on");
		assert.equal(isFastModeEnabled(), true); assert.equal(saved(), true);
		assert.match(h.notices.at(-1).message, /Fast mode is on \(Anthropic fast\)/);
		assert.ok(h.completions("fast ").some(o => o.value === "fast status"));
		on.model_select({ model: { provider: "anthropic", api: "anthropic-messages", id: "claude-sonnet-5" } }, h.ctx);
		assert.match(h.notices.at(-1).message, /does not support Anthropic fast mode/);
		await h.tool("fast off");
		assert.equal(isFastModeEnabled(), false); assert.equal(saved(), false);
		await h.tool("fast status");
		assert.equal(h.notices.at(-1).message, "Fast mode is off (Anthropic fast)");
		h.ctx.model = { provider: "openrouter", api: "openai-completions", id: "x" };
		await h.tool("fast on");
		assert.equal(isFastModeEnabled(), false);
		assert.match(h.notices.at(-1).message, /unavailable for the current provider/);
		setFastModeEnabled(false);
	} finally { if (oldHome === undefined) delete process.env.PHI_HOME; else process.env.PHI_HOME = oldHome; }
});


















