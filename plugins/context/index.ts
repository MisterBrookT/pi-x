/**
 * `/context` — what is in the context window, and which part put it there.
 *
 * Pi reports one total, which tells you a session is filling up but not why. In
 * practice one tool usually dominates, so this attributes tool results to the
 * tool that produced them and shows each share of the window.
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { renderContextHtml } from "./context-html.ts";
import { sessionContextUsage } from "../core/session-cache.ts";
import { buildParts, buildReport, renderParts, renderReport, sizeOf, type ContextPart } from "./context-usage.ts";
import { originOf, toolChars } from "../core/tool-inventory.ts";
import { injectedSections } from "../shared/injected-context.ts";

/** Active tool schemas, which ride along on every request. */
const schemaChars = (pi: ExtensionAPI): { chars: number; count: number } => {
	const active = new Set(pi.getActiveTools());
	const tools = pi.getAllTools().filter((tool) => active.has(tool.name));
	return { chars: tools.reduce((sum, tool) => sum + toolChars(tool), 0), count: tools.length };
};

/**
 * Entries actually sent, with compaction applied.
 *
 * The full branch would overstate a compacted session, sometimes by an order of
 * magnitude, because the summarized history is no longer sent.
 */
const contextEntries = (ctx: ExtensionContext): unknown[] => {
	const manager = ctx.sessionManager;
	const build = manager.buildContextEntries?.bind(manager);
	return (build ? build() : manager.getBranch()) as unknown[];
};

export const report = (pi: ExtensionAPI, ctx: ExtensionContext) => {
	const schemas = schemaChars(pi);
	return buildReport({
		entries: contextEntries(ctx),
		systemPrompt: ctx.getSystemPrompt?.() ?? undefined,
		toolSchemaChars: schemas.chars,
		toolCount: schemas.count,
		windowTokens: ctx.model?.contextWindow,
	});
};

/** Where the exported prompt lands, relative to the project. */
const PROMPT_EXPORT_PATH = join(".phi", "system-prompt.md");

/** Where the exported context page lands, relative to the project. */
const HTML_EXPORT_PATH = join(".phi", "context.html");

/**
 * Export the whole window as one readable page.
 *
 * The terminal report is a proportion view; inspecting the actual system
 * prompt, tool schemas, and message bodies needs room and a search box, which
 * is a browser rather than a transcript.
 */
/**
 * Hand the finished page to the desktop browser.
 *
 * A path in the transcript is not the result the reader wants; the result is
 * the page on screen. Failing to open is not a failed export, so the caller
 * reports the file either way.
 */
import { openInBrowser } from "./open-browser.ts";
export { openInBrowser };

/** brook 11-15: the real source of a tool: builtin, phi extension, or mcp:<server> (Pi's MCP tools say "builtin"). */
export const toolSource = (tool: { name: string; sourceInfo?: { source?: string }; namespace?: { name?: string } }): string => {
	const mcp = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(tool.name);
	if (mcp) return `mcp:${mcp[1]}`;
	const o = originOf(tool as never);
	return o === "phi" ? "phi extension" : o;
};

export const exportHtml = async (pi: ExtensionAPI, ctx: ExtensionContext): Promise<string> => {
	const path = resolve(ctx.cwd, HTML_EXPORT_PATH);
	const active = new Set(pi.getActiveTools());
	const html = renderContextHtml({
		report: report(pi, ctx),
		systemPrompt: ctx.getSystemPrompt?.(),
		injected: await injectedSections(ctx),
		tools: pi.getAllTools().map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
			origin: toolSource(tool),
			active: active.has(tool.name),
			deferred: (tool as { exposure?: string }).exposure === "deferred",
		})),
		entries: contextEntries(ctx) as never[],
		model: ctx.model?.id ?? ctx.model?.name,
		cwd: ctx.cwd,
		measured: sessionContextUsage(ctx as never),
	});
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, html, "utf8");
	await openPage(path);
	return path;
};

/**
 * Alt+E — write the exact effective prompt to a file.
 *
 * The full prompt is a file to read in an editor, not console output, and
 * exporting it is a rare inspection step. A shortcut keeps it one keystroke
 * away without spending a name in the command list.
 */
const exportPrompt = async (ctx: ExtensionContext): Promise<string> => {
	const path = resolve(ctx.cwd, PROMPT_EXPORT_PATH);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, ctx.getSystemPrompt(), "utf8");
	return path;
};

/** Overridable so tests never launch a real browser. */
let openPage = openInBrowser;
export const setBrowserOpener = (opener: typeof openInBrowser): void => {
	openPage = opener;
};

/** Every part of the current window with its text: prompt sections, active tool schemas, memory, messages by source. */
export const parts = async (pi: ExtensionAPI, ctx: ExtensionContext): Promise<ContextPart[]> => {
	const active = new Set(pi.getActiveTools());
	return buildParts({
		systemPrompt: ctx.getSystemPrompt?.() ?? undefined,
		tools: pi.getAllTools().filter((tool) => active.has(tool.name)),
		injected: await injectedSections(ctx),
		entries: contextEntries(ctx) as never[],
	});
};

/** /context output is shown on the Mac and the phone (one session message) and never sent to the model. */
const CONTEXT_MESSAGE = "phi-context";

export default function context(pi: ExtensionAPI) {
	let lastCtx: ExtensionContext | undefined;
	pi.on("session_start", (_event, ctx) => { lastCtx = ctx; });
	pi.on("context", (event: any) => {
		const kept = event.messages.filter((message: any) => message?.customType !== CONTEXT_MESSAGE);
		return kept.length === event.messages.length ? undefined : { messages: kept };
	});
	const show = (ctx: ExtensionContext, text: string) => {
		if (typeof (pi as any).sendMessage === "function") pi.sendMessage({ customType: CONTEXT_MESSAGE, content: text, display: true }, { triggerTurn: false });
		else ctx.ui.notify(text, "info");
	};
	// brook 11-15: one thing only. /context opens the full context as an HTML page; no subcommands.
	pi.registerCommand("context", {
		description: "Open the full context window as an HTML page in your browser",
		handler: async (_args, ctx) => {
			lastCtx = ctx;
			try { ctx.ui.notify(`Context opened in your browser, ${await exportHtml(pi, ctx)}`, "info"); }
			catch (error) { ctx.ui.notify(`Could not open the context page: ${(error as Error).message}`, "error"); }
		},
	});


	pi.registerShortcut("alt+e", {
		description: "Export the effective Phi system prompt",
		handler: async (ctx) => {
			try {
				ctx.ui.notify(`System prompt exported to ${await exportPrompt(ctx)}`, "info");
			} catch (error) {
				ctx.ui.notify(`Could not export the system prompt: ${(error as Error).message}`, "error");
			}
		},
	});

	pi.registerShortcut("alt+h", {
		description: "Open the full context as an HTML page in your browser",
		handler: async (ctx) => {
			try {
				ctx.ui.notify(`Context opened in your browser, ${await exportHtml(pi, ctx)}`, "info");
			} catch (error) {
				ctx.ui.notify(`Could not export the context: ${(error as Error).message}`, "error");
			}
		},
	});
}

export { sizeOf };
