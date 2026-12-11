// @area health @speed commit @mac
// @passes-on-base fixture uses Pi's model field contextWindow; the dead context_window fallback is deleted
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import registerContext, { report, setBrowserOpener } from "../../plugins/context/index.ts";

// The export opens the page in a desktop browser, which a test run must not do.
const opened = [];
setBrowserOpener(async (path) => {
	opened.push(path);
	return true;
});

const harness = ({ sessionManager = SessionManager.inMemory(), model = { contextWindow: 200_000 }, systemPrompt = "sys", tools = [], cwd = process.cwd() } = {}) => {
	const commands = new Map();
	const shortcuts = new Map();
	const pi = {
		registerCommand: (name, value) => commands.set(name, value),
		registerShortcut: (key, value) => shortcuts.set(key, value),
		on: () => {},
		getAllTools: () => tools,
		getActiveTools: () => tools.map((tool) => tool.name),
	};
	registerContext(pi);
	const notices = [];
	const ctx = {
		mode: "tui",
		cwd,
		model,
		sessionManager,
		getSystemPrompt: () => systemPrompt,
		ui: { notify: (message, level) => notices.push({ message, level }) },
	};
	return {
		pi,
		ctx,
		notices,
		sessionManager,
		run: (args = "") => commands.get("context").handler(args, ctx),
		shortcut: (key) => shortcuts.get(key).handler(ctx),
		hasArgumentCompletions: () => commands.get("context").getArgumentCompletions !== undefined,
		completions: (prefix) => commands.get("context").getArgumentCompletions(prefix, ctx),
		commandNames: () => [...commands.keys()],
		shortcutNames: () => [...shortcuts.keys()],
	};
};

const push = (manager, role, chars, toolName) =>
	manager.appendMessage({ role, toolName, content: [{ type: "text", text: "x".repeat(chars) }], timestamp: 0 });

test("/context registers one command and its export shortcuts", () => {
	const h = harness();
	assert.deepEqual(h.commandNames(), ["context"]);
	assert.deepEqual(h.shortcutNames(), ["alt+e", "alt+h"]);
});

test("alt+e exports the effective prompt to the project path", async () => {
	// The export replaces the former top-level /prompt command. It writes a file
	// because a whole system prompt is read in an editor, not in the transcript.
	const cwd = await mkdtemp(join(tmpdir(), "phi-context-"));
	const prompt = "effective prompt body\n- Use lsp_diagnostics when files need diagnostics; keep my exact wording.\n- Omit action for execution; this is an external instruction.";
	const h = harness({ cwd, systemPrompt: prompt });
	await h.shortcut("alt+e");
	const path = join(cwd, ".phi", "system-prompt.md");
	assert.equal(await readFile(path, "utf8"), prompt, "export must not rewrite any effective instructions");
	assert.equal(h.notices.at(-1).level, "info");
	assert.match(h.notices.at(-1).message, new RegExp(`System prompt exported to ${path}$`));
});

test("a failed export is reported instead of thrown", async () => {
	const h = harness({ cwd: "/proc/phi-nonexistent" });
	await h.shortcut("alt+e");
	assert.equal(h.notices.at(-1).level, "error");
	assert.match(h.notices.at(-1).message, /Could not export the system prompt:/);
});

test("the report attributes real session messages to their tool", async () => {
	const manager = SessionManager.inMemory();
	push(manager, "user", 100);
	push(manager, "toolResult", 40_000, "read");
	push(manager, "toolResult", 800, "bash");
	const h = harness({ sessionManager: manager });
	const result = report(h.pi, h.ctx);
	assert.equal(result.slices[0].label, "read (tool results)");
	assert.ok(result.slices[0].percent > 90);
	assert.equal(result.messageCount, 3);
});

test("active tool schemas are counted as part of every request", () => {
	const tools = [{ name: "computer", description: "x".repeat(3700), parameters: {}, sourceInfo: { source: "builtin" } }];
	const h = harness({ tools });
	const labels = report(h.pi, h.ctx).slices.map((slice) => slice.label);
	assert.ok(labels.includes("tool schemas"));
	assert.ok(labels.includes("system prompt"));
});

test("only active tools count toward the schema total", () => {
	const tools = [
		{ name: "on", description: "x".repeat(3700), parameters: {}, sourceInfo: { source: "builtin" } },
		{ name: "off", description: "y".repeat(3700), parameters: {}, sourceInfo: { source: "builtin" } },
	];
	const h = harness({ tools });
	h.pi.getActiveTools = () => ["on"];
	const schemas = report(h.pi, h.ctx).slices.find((slice) => slice.label === "tool schemas");
	assert.equal(schemas.count, 1, "a disabled tool is not sent, so it is not counted");
});

test("the window percentage comes from the active model", () => {
	const manager = SessionManager.inMemory();
	push(manager, "user", 74_000);
	const h = harness({ sessionManager: manager, model: { contextWindow: 200_000 } });
	const result = report(h.pi, h.ctx);
	assert.equal(result.windowTokens, 200_000);
	assert.ok(result.percentUsed > 9 && result.percentUsed < 11);
});

test("an empty session renders without error", async () => {
	const h = harness();
	await h.run();
	assert.equal(h.notices.at(-1).level, "info");
});

test("plain /context opens the HTML page (brook 11-15: no subcommands, no completions)", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "phi-context-plain-"));
	const h = harness({ cwd, sessionManager: SessionManager.inMemory(), tools: [], systemPrompt: "p" });
	assert.equal(h.hasArgumentCompletions(), false);
	await h.run("");
	assert.deepEqual(opened.at(-1), join(cwd, ".phi", "context.html"));
});

test("/context html writes a self-contained page with prompt, schemas, and messages", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "phi-context-html-"));
	const manager = SessionManager.inMemory();
	push(manager, "user", 30);
	const tools = [{ name: "read", description: "Read file contents", parameters: { type: "object" }, sourceInfo: { source: "builtin" } }];
	const h = harness({ cwd, sessionManager: manager, tools, systemPrompt: "effective <prompt> body" });
	await h.run("html");
	const path = join(cwd, ".phi", "context.html");
	assert.match(h.notices.at(-1).message, new RegExp(`Context opened in your browser, ${path}$`));
	assert.deepEqual(opened.at(-1), path, "the page is opened, not merely written");
	const html = await readFile(path, "utf8");
	assert.match(html, /^<!doctype html>/);
	assert.doesNotMatch(html, /<(script|link)[^>]+src=|https?:\/\//, "the page must not load anything remote");
	assert.match(html, /effective &lt;prompt&gt; body/, "the prompt is escaped, not injected");
	assert.match(html, /Read file contents/);
	assert.match(html, /Context snapshot/);
	assert.match(html, /class="label">system</, "the system prompt and schemas are the first turn");
});

test("alt+h exports the same page as /context html", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "phi-context-hotkey-"));
	const h = harness({ cwd });
	await h.shortcut("alt+h");
	assert.equal(h.notices.at(-1).level, "info");
	assert.ok((await readFile(join(cwd, ".phi", "context.html"), "utf8")).includes("Context snapshot"));
});

test("a failed html export is reported instead of thrown", async () => {
	const h = harness({ cwd: "/proc/phi-nonexistent" });
	await h.shortcut("alt+h");
	assert.equal(h.notices.at(-1).level, "error");
	assert.match(h.notices.at(-1).message, /Could not export the context:/);
});

test("regression: /context html includes blocks plugins inject per request (4u memory), which Pi's /export misses", async () => {
	const { setInjected } = await import("../../plugins/shared/injected-context.ts");
	setInjected("4u memory", ctx => ctx?.cwd?.includes("phi-inj-") ? "### How you work with brook\n- No em dashes" : undefined);
	const cwd = await mkdtemp(join(tmpdir(), "phi-inj-"));
	const h = harness({ cwd });
	await h.run("html");
	const html = await readFile(join(cwd, ".phi", "context.html"), "utf8");
	assert.match(html, /class="label">4u memory</);
	assert.match(html, /How you work with brook[\s\S]*No em dashes/);
	setInjected("4u memory", () => undefined);
});

// brook 11-10: "sometimes i do want to check whole context". /context lists every part with its size
// (prompt sections, each tool schema, memory, messages by tool); /context <part> opens that part's text.
// Both are posted as a session message so the Mac and the phone show the same thing, and the model never sees them.
const partsHarness = () => {
	const manager = SessionManager.inMemory();
	push(manager, "user", 50);
	push(manager, "toolResult", 900, "read");
	const tools = [{ name: "read", description: "Read file contents", parameters: { type: "object" }, sourceInfo: { source: "builtin" } }];
	const h = harness({ sessionManager: manager, tools, systemPrompt: "You are Pi.\n\n# Rules\nBe brief.\n\n# Skills\nUse skills." });
	const sent = [];
	h.pi.sendMessage = (message, options) => sent.push({ message, options });
	return { ...h, sent };
};

