// @area tools @speed commit @mac
import assert from "node:assert/strict";
import test from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import { createEventBus } from "@earendil-works/pi-coding-agent";
const capabilityActions = (pi, capabilityId) => {
	const query = { capabilityId, actions: [] };
	pi.events.emit("phi:capability-actions:query", query);
	return query.actions;
};
import registerComputer from "../../plugins/computer/index.ts";
import { kvDel } from "../../plugins/shared/phidb.ts";
import { markBrookMessage } from "../../plugins/shared/presence.ts";

const okResult = (text, stateId) => ({
	content: [{ type: "text", text }],
	details: { stateId },
});

/** A fake backend module matching the real bridge's executor signature. */
const createFakeBackend = () => {
	const seen = [];
	let counter = 0;
	const executor = (name) => (toolCallId, params, signal, onUpdate, ctx) => {
		seen.push({ name, toolCallId, params, ctx });
		counter += 1;
		return Promise.resolve(okResult(`@e1 window "App"\n@e9 button "Send"`, `S${counter}`));
	};
	let setupCalls = 0;
	return {
		seen,
		setupCalls: () => setupCalls,
		module: {
			executeFind: executor("find_roots"),
			executeObserve: executor("observe_ui"),
			executeSearchUi: executor("search_ui"),
			executeExpandUi: executor("expand_ui"),
			executeInspectUi: executor("inspect_ui"),
			executeAct: executor("act_ui"),
			executeReadText: executor("read_text"),
			executeWaitFor: executor("wait_for"),
			executeLaunchBrowser: executor("launch_browser"),
			executeNavigateBrowser: executor("navigate_browser"),
			executeEvaluateBrowser: (toolCallId, params) => {
				seen.push({ name: "evaluate_browser", params });
				return Promise.resolve({
					content: [{ type: "text", text: `@e1 page\nEvaluation value: 42` }],
					details: { stateId: "S99" },
				});
			},
			ensureComputerUseSetup: async () => {
				setupCalls += 1;
			},
		},
	};
};

const harness = ({ backend, bridge, mode = "tui", confirmAnswer = true, online, tcc = "kTCCServiceAccessibility|2\nkTCCServiceScreenCapture|2" } = {}) => {
	let tool;
	const commands = new Map();
	const handlers = new Map();
	const pi = {
		events: createEventBus(),
		registerTool: (value) => { tool = value; },
		registerCommand: (name, value) => commands.set(name, value),
		on: (event, handler) => handlers.set(event, handler),
		exec: async () => ({ code: 0, stdout: tcc, stderr: "" }),
	};
	if (online !== undefined) markBrookMessage(Date.now() - (online ? 0 : 31 * 60_000)); else kvDel("brook-last-message");
	registerComputer(pi, backend ? { backend } : bridge ? { bridge } : undefined);
	const confirms = [];
	const ctx = {
		mode,
		ui: {
			confirm: async (title, body) => {
				confirms.push(`${title}: ${body}`);
				return confirmAnswer;
			},
		},
	};
	const notices = [];
	ctx.ui.notify = (message, level) => notices.push({ message, level });
	return {
		tool, ctx, confirms, notices,
		commandNames: () => [...commands.keys()],
		action: (verb) => capabilityActions(pi, "computer").find((entry) => entry.verb === verb)?.run(ctx),
		actionVerbs: () => capabilityActions(pi, "computer").map((entry) => entry.verb),
		emit: (event) => handlers.get(event)?.({}, ctx),
	};
};

/** Returns the parsed arguments; throws when the call does not match the schema. */
const validate = (tool, args) =>
	validateToolArguments(tool, { type: "toolCall", id: "test", name: tool.name, arguments: args });

test("registers a single computer tool with a valid schema", () => {
	const { tool } = harness();
	assert.equal(tool.name, "computer");
	assert.equal(tool.executionMode, "sequential");
	assert.deepEqual(validate(tool, { script: "return 1;" }), { script: "return 1;" });
	assert.deepEqual(validate(tool, { script: "x", maxActions: 5 }), { script: "x", maxActions: 5 });
	assert.throws(() => validate(tool, {}), "script is required");
	assert.throws(() => validate(tool, { script: "x", maxActions: 0 }), "maxActions has a floor");
});

test("the description documents the cua API the model must write against", () => {
	const { tool } = harness();
	for (const fragment of ["cua.look(", "s.look(", "act(action | action[], expect, { target })", ".eval("]) {
		assert.ok(tool.description.includes(fragment), `missing ${fragment}`);
	}
	// The full tutorial lives in the computer-use skill; the schema pays for
	// the API surface only, on every request.
	// brook 11-18: length is a warning, not a cap.
	if (tool.description.length > 1800) console.warn(`warning: computer description is ${tool.description.length} chars (soft limit 1800)`);
});

test("guidelines, if any, name the tool and do not repeat the description (each rule once, 11-10)", () => {
	const { tool } = harness();
	for (const line of tool.promptGuidelines ?? []) assert.match(line, /computer/);
	assert.doesNotMatch((tool.promptGuidelines ?? []).join("\n"), /CLI|expect/);
});

test("reports a clear install hint when the backend is absent", async () => {
	const { tool, ctx } = harness({ bridge: "file:///no-such-phi-backend/bridge.ts" });
	const result = await tool.execute("call-1", { script: "return 1;" }, undefined, undefined, ctx);
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /plugins\/computer\/bridge\.ts.*npm install/);
});

test("runs a script against the backend and returns its value", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module });
	const result = await tool.execute(
		"call-1",
		{ script: `const s = await cua.observe({ root: "@r1" }); await s.search({ text: "x" }); return s.id;` },
		undefined,
		undefined,
		ctx,
	);
	assert.equal(result.isError, false);
	assert.equal(result.details.value, "S1");
	assert.deepEqual(backend.seen.map((c) => c.name), ["observe_ui", "search_ui"]);
	assert.equal(backend.setupCalls(), 1, "setup runs before the script");
});

test("backend executors receive the tool call id and context", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module });
	await tool.execute("call-42", { script: `await cua.observe(); return 1;` }, undefined, undefined, ctx);
	assert.equal(backend.seen[0].toolCallId, "call-42");
	assert.equal(backend.seen[0].ctx, ctx);
});

test("brook offline (no message in 30 min): actions are denied before any confirmation opens", async () => {
	const backend = createFakeBackend();
	const { tool, ctx, confirms, notices } = harness({ backend: backend.module, online: false });
	await tool.execute("id", { script: `const s = await cua.observe(); await s.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } });` }, undefined, undefined, ctx);
	assert.equal(confirms.length, 0);
	assert.match(notices.at(-1).message, /offline/);
});

test("an irreversible action prompts through ctx.ui.confirm and proceeds when allowed", async () => {
	const backend = createFakeBackend();
	const { tool, ctx, confirms } = harness({ backend: backend.module, confirmAnswer: true });
	const result = await tool.execute(
		"call-1",
		{ script: `const s = await cua.observe(); await s.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } }); return "sent";` },
		undefined,
		undefined,
		ctx,
	);
	assert.equal(confirms.length, 1);
	assert.match(confirms[0], /press @e9/);
	assert.equal(result.details.value, "sent");
	assert.ok(backend.seen.some((c) => c.name === "act_ui"));
});

test("declining the prompt fails the script and never reaches the backend", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module, confirmAnswer: false });
	const result = await tool.execute(
		"call-1",
		{ script: `const s = await cua.observe(); await s.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } }); return "sent";` },
		undefined,
		undefined,
		ctx,
	);
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /User declined/);
	assert.ok(!backend.seen.some((c) => c.name === "act_ui"));
});

test("without a TUI there is no gate, so irreversible actions are refused", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module, mode: "headless" });
	const result = await tool.execute(
		"call-1",
		{ script: `const s = await cua.observe(); await s.act({ action: "press", ref: "@e9" }, undefined, { target: { title: "App" } }); return 1;` },
		undefined,
		undefined,
		ctx,
	);
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /without a confirmation gate/);
	assert.ok(!backend.seen.some((c) => c.name === "act_ui"));
});

test("maxActions bounds the script and the failure names the budget", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module });
	const result = await tool.execute(
		"call-1",
		{
			script: `let s = await cua.observe(); while (true) s = await s.act({ action: "click", ref: "@e1" });`,
			maxActions: 2,
		},
		undefined,
		undefined,
		ctx,
	);
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /exceeded 2 UI actions/);
	assert.equal(result.details.actions, 2);
});

test("the rendered result carries log, trace, and result for the model", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module });
	const result = await tool.execute(
		"call-1",
		{ script: `const s = await cua.observe(); log("looking"); return 7;` },
		undefined,
		undefined,
		ctx,
	);
	const text = result.content[0].text;
	assert.match(text, /Log:\n {2}looking/);
	assert.match(text, /Trace \(1 calls, 0 actions\)/);
	assert.match(text, /Result: 7/);
});

test("a failing script still returns the trace of what already ran", async () => {
	const backend = createFakeBackend();
	const { tool, ctx } = harness({ backend: backend.module });
	const result = await tool.execute(
		"call-1",
		{ script: `await cua.observe(); await cua.roots(); throw new Error("late failure");` },
		undefined,
		undefined,
		ctx,
	);
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /observe_ui/);
	assert.match(result.content[0].text, /find_roots/);
	assert.match(result.content[0].text, /Error: late failure/);
});

test("an unreadable TCC database does not block: the helper's own permission check decides", async () => {
	const backend = createFakeBackend();
	let tool;
	registerComputer(
		{
			events: createEventBus(),
			registerTool: (v) => { tool = v; },
			registerCommand: () => {},
			on: () => {},
			exec: async () => ({ code: 1, stdout: "", stderr: "unable to open database file" }),
		},
		{ backend: backend.module },
	);
	await tool.execute("c1", { script: "return 1;" }, undefined, undefined, { mode: "tui", ui: {} });
	assert.equal(backend.setupCalls(), 1, "the helper's setup runs and checks the permissions itself");
});

test("a missing permission blocks the script before the backend is touched", async () => {
	const backend = createFakeBackend();
	let tool;
	registerComputer(
		{
			events: createEventBus(),
			registerTool: (v) => { tool = v; },
			registerCommand: () => {},
			on: () => {},
			exec: async () => ({ code: 0, stdout: "kTCCServiceAccessibility|0", stderr: "" }),
		},
		{ backend: backend.module },
	);
	const result = await tool.execute("c1", { script: "return 1;" }, undefined, undefined, { mode: "tui", ui: {} });
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /Accessibility — denied/);
	assert.equal(backend.setupCalls(), 0, "setup is not attempted without permissions");
	assert.equal(backend.seen.length, 0);
});

test("the computer capability contributes check and stop actions to /tool", () => {
	// /tool already owns the capability, so its maintenance actions belong there
	// rather than to a top-level command that names the capability again.
	assert.deepEqual(harness().actionVerbs(), ["check", "stop"]);
});

test("computer use registers no slash command of its own", () => {
	assert.deepEqual(harness().commandNames(), []);
});

test("the check action reports backend and permission state together", async () => {
	const backend = createFakeBackend();
	const h = harness({ backend: backend.module });
	await h.action("check");
	assert.equal(h.notices[0].level, "info");
	assert.match(h.notices[0].message, /Backend plugins\/computer\/bridge\.ts loaded/);
	assert.match(h.notices[0].message, /Computer use is ready/);
});

// brook 2026-12-09 (refactor phase 3, found by tsc --strict): the check passed "warn", which Pi does not know, so a
// missing permission showed as a plain status line. Pi's kinds are info, warning and error.
test("the check action warns when a permission is missing", async () => {
	const backend = createFakeBackend();
	const h = harness({ backend: backend.module, tcc: "kTCCServiceAccessibility|0\nkTCCServiceScreenCapture|2" });
	await h.action("check");
	assert.equal(h.notices[0].level, "warning");
});

test("the stop action releases the managed browser", async () => {
	// A managed browser is spawned detached, so without an explicit release a
	// Chrome window and its throwaway profile directory outlive the work.
	const backend = createFakeBackend();
	let shutdowns = 0;
	backend.module.shutdownComputerUseSession = async () => { shutdowns += 1; };
	const h = harness({ backend: backend.module });
	await h.action("stop");
	assert.equal(shutdowns, 1);
	assert.match(h.notices.at(-1).message, /managed browser closed/);
});

test("ending the session releases the managed browser too", async () => {
	const backend = createFakeBackend();
	let shutdowns = 0;
	backend.module.shutdownComputerUseSession = async () => { shutdowns += 1; };
	const h = harness({ backend: backend.module });
	await h.emit("session_shutdown");
	assert.equal(shutdowns, 1, "quitting does not leak a browser process");
});

test("stopping is safe when the backend cannot release anything", async () => {
	const backend = createFakeBackend();
	delete backend.module.shutdownComputerUseSession;
	const h = harness({ backend: backend.module });
	await h.action("stop");
	await h.emit("session_shutdown");
	assert.match(h.notices.at(-1).message, /No computer-use session/);
});

test("running a script points the backend at the keychain-safe Chrome shim", async () => {
	// The managed browser's throwaway profile otherwise makes macOS show a modal
	// "Keychain Not Found" dialog over whatever the user is doing.
	if (process.platform !== "darwin") return;
	const previous = process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
	delete process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
	try {
		const backend = createFakeBackend();
		const h = harness({ backend: backend.module });
		await h.tool.execute("t", { script: "return 1;" }, undefined, undefined, h.ctx);
		const shim = process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
		if (shim === undefined) return; // No Chrome installed on this machine.
		const { readFileSync } = await import("node:fs");
		assert.match(readFileSync(shim, "utf8"), /--use-mock-keychain/);
	} finally {
		if (previous === undefined) delete process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
		else process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE = previous;
	}
});

test("an executable the user set themselves is left alone", async () => {
	const previous = process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
	process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE = "/my/own/chrome";
	try {
		const backend = createFakeBackend();
		const h = harness({ backend: backend.module });
		await h.tool.execute("t", { script: "return 1;" }, undefined, undefined, h.ctx);
		assert.equal(process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE, "/my/own/chrome");
	} finally {
		if (previous === undefined) delete process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE;
		else process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE = previous;
	}
});
