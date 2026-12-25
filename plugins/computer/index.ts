/**
 * `computer` — a Codex-style script surface over bridge.ts (Phi's own copy of @injaneity/pi-computer-use).
 *
 * The model writes one JavaScript program instead of one tool call per UI step,
 * so loops and extraction cost a single round trip. Every backend call is
 * metered and traced, and irreversible actions are gated, so the speed of code
 * execution does not cost the reviewability of structured tool calls.
 *
 * The backend is an optional peer: when it is absent the tool is not registered
 * and the rest of phi loads normally.
 */

import { existsSync } from "node:fs";
import type { AgentToolResult, AgentToolUpdateCallback, ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { callTitle, resultLines, scriptSummary } from "./computer-render.ts";
import { CHROME_CANDIDATES, installWrapper } from "./chrome-wrapper.ts";
import { createCuaRuntime } from "./computer-script.ts";
import { type ComputerOperations, DEFAULT_BUDGET } from "./computer-api.ts";
import { macDesk, macScreenOperations } from "./computer-screen.ts";
import { choosePix } from "./pix-app.ts";
import { HELPER_APP_PATH, macosHelper } from "./macos-helper.ts";
import { renderOutcome, runScript } from "./computer-runner.ts";
import { hostServices, withSpecialistExposure } from "../shared/host-services.ts";
import { checkPermissions, renderReport } from "./computer-permissions.ts";
import { brookOnline, lastBrookMessage } from "../shared/presence.ts";

const BACKEND = "plugins/computer/bridge.ts";

const API_DOC = `
Write JavaScript with \`cua\`, \`log(...)\`, \`signal\`; \`return\` the result. One browser launch per script. Keep scripts short: they hold pointer, keyboard, and focus, and stop after two minutes.

  const s = await cua.look({ app: "Notes" }); // or { pid }, { windowId }, { url }, { root }, { state }, { app, mode: "screen" }
  await s.look({ query: "Send" }) // no new capture: { ref, depth } | { ref, inspect: true } | { ref, read: true } | { wait }
  const next = await s.act(action | action[], expect, { target })
  await s.eval("document.title"); await s.navigate(url) // { url } states only

{ app } skips a copy the tool launched. Logged-in sites: use { app: "Google Chrome" }; { url } is an empty profile.

Actions: press | click | setText | typeText | keypress | scroll | drag | moveMouse, e.g. { action: "setText", ref: "@e7", text: "hi" }. Prefer refs; x/y only without an element. Pass expect (e.g. { text: "Sent", until: "present" }): a delivered click is not a done action.

Irreversible acts (Send/Pay/Delete, Enter in screen mode) need { target: { title } } (exact window/chat title) or { target: { url } }; re-checked before running, refused on mismatch, then confirmed by the user once.

After the first look, act results show only what changed. A replaced window is re-found once by pid. Screen mode (no AX tree, e.g. WeChat): OCR lines as @t refs.
`.trim();

const Params = Type.Object({
	script: Type.String({
		description: "JavaScript body; return the result",
		maxLength: 20000,
	}),
	maxActions: Type.Optional(
		Type.Number({ description: "Cap on UI actions (default 40)", minimum: 1, maximum: 200 }),
	),
});

interface BackendModule {
	executeFind: BackendExecutor;
	executeObserve: BackendExecutor;
	executeSearchUi: BackendExecutor;
	executeExpandUi: BackendExecutor;
	executeInspectUi: BackendExecutor;
	executeAct: BackendExecutor;
	executeReadText: BackendExecutor;
	executeWaitFor: BackendExecutor;
	executeLaunchBrowser: BackendExecutor;
	executeNavigateBrowser: BackendExecutor;
	executeEvaluateBrowser: BackendExecutor;
	ensureComputerUseSetup: (ctx: ExtensionContext, signal?: AbortSignal) => Promise<void>;
	/** Kills the managed browser and clears cached state; absent in older backends. */
	shutdownComputerUseSession?: () => Promise<void>;
}

type BackendExecutor = (
	toolCallId: string,
	params: unknown,
	signal: AbortSignal | undefined,
	onUpdate: undefined,
	ctx: ExtensionContext,
) => Promise<{ content?: Array<{ type?: string; text?: string }>; details?: unknown }>;

// brook 11-21: Phi owns its copy of the backend (from @injaneity/pi-computer-use 0.5.1, trimmed to what Phi uses).
// Loaded lazily: the first computer call pays for it, not Pi startup.
const BRIDGE = new URL("./bridge.ts", import.meta.url).href;

const loadBackend = async (bridge = BRIDGE): Promise<BackendModule | undefined> => {
	try {
		return (await import(bridge)) as unknown as BackendModule;
	} catch {
		return undefined;
	}
};

/** Bind the backend's executors to one tool call's id, signal, and context. */
const bindOperations = (
	backend: BackendModule,
	toolCallId: string,
	signal: AbortSignal | undefined,
	ctx: ExtensionContext,
): ComputerOperations => {
	const call = (executor: BackendExecutor) => (params: unknown) =>
		executor(toolCallId, params, signal, undefined, ctx);
	return {
		find: call(backend.executeFind),
		observe: call(backend.executeObserve),
		search: call(backend.executeSearchUi),
		expand: call(backend.executeExpandUi),
		inspect: call(backend.executeInspectUi),
		act: call(backend.executeAct),
		readText: call(backend.executeReadText),
		waitFor: call(backend.executeWaitFor),
		launchBrowser: call(backend.executeLaunchBrowser),
		navigateBrowser: call(backend.executeNavigateBrowser),
		evaluateBrowser: call(backend.executeEvaluateBrowser),
	} as ComputerOperations;
};

/** Reads the SIP-protected system TCC database. Read-only by construction. */
const tccOperations = (pi: ExtensionAPI) => ({
	platform: process.platform,
	async query(sql: string) {
		const result = await pi.exec("sqlite3", ["/Library/Application Support/com.apple.TCC/TCC.db", sql], {
			timeout: 5000,
		});
		if (result.code !== 0) throw new Error(result.stderr.trim() || `sqlite3 exited ${result.code}`);
		return result.stdout;
	},
});

/**
 * Point the backend at a Chrome shim that adds `--use-mock-keychain`.
 *
 * Without it, the managed browser's throwaway profile makes macOS show a
 * "Keychain Not Found" dialog over whatever the user is doing. Done once per
 * process, and never overrides an executable the user set themselves.
 */
let chromeWrapperInstalled = false;
const suppressChromeKeychainPrompt = () => {
	if (chromeWrapperInstalled || process.platform !== "darwin") return;
	chromeWrapperInstalled = true;
	if (process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE) return;
	try {
		const executable = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
		if (!executable) return;
		process.env.PI_COMPUTER_USE_CHROME_EXECUTABLE = installWrapper({ executable });
	} catch {
		// A missing temp directory or read-only filesystem only means the prompt
		// may appear; it must never stop the tool from running.
	}
};

/** A JSON-safe copy of a script result; anything not serializable becomes its string form. */
export function plainValue(v: unknown): unknown {
	if (v === undefined) return undefined;
	try { const s = JSON.stringify(v, (_k, x) => x instanceof Promise ? "[Promise: not awaited]" : typeof x === "function" ? undefined : typeof x === "bigint" ? String(x) : x); return s === undefined ? String(v) : JSON.parse(s); } catch { return String(v); }
}

interface ComputerHost {
	computerVerbs?: (script: string) => string[];
}

export default function computer(pi: ExtensionAPI, options?: { backend?: BackendModule; bridge?: string }) {
	let backendPromise: Promise<BackendModule | undefined> | undefined;
	const backendOnce = () => {
		backendPromise ??= options?.backend ? Promise.resolve(options.backend) : loadBackend(options?.bridge);
		return backendPromise;
	};

	/**
	 * Shut the backend down when the session ends.
	 *
	 * A managed browser is spawned detached, and the backend only tracks the most
	 * recent one, so without this a quit leaves Chrome windows and their
	 * throwaway profile directories behind.
	 */
	pi.on("session_shutdown", async () => {
		const backend = await backendOnce().catch(() => undefined);
		await backend?.shutdownComputerUseSession?.().catch(() => {});
	});

	const stop = async (ctx: ExtensionContext) => {
		const backend = await backendOnce().catch(() => undefined);
		if (!backend?.shutdownComputerUseSession) {
			ctx.ui.notify("No computer-use session to stop.", "info");
			return;
		}
		await backend.shutdownComputerUseSession();
		ctx.ui.notify("Stopped: managed browser closed and cached UI state cleared.", "info");
	};

	const check = async (ctx: ExtensionContext) => {
		const pix = await choosePix();
		const report = pix.app ? undefined : await checkPermissions(tccOperations(pi));
		const backend = await backendOnce();
		const text = [
			backend ? `\u2713 Backend ${BACKEND} loaded` : `\u2717 Backend ${BACKEND} not found`,
			...(report ? [renderReport(report, HELPER_APP_PATH), pix.app ? "" : pix.why] : ["Computer use is ready, through pix.app."]),
		].join("\n");
		ctx.ui.notify(text, (!report || report.ready) && backend ? "info" : "warning");
	};

	/**
	 * Computer use is a `/tool` capability, so its maintenance actions belong to
	 * that row rather than to a top-level command of their own.
	 */
	pi.events.on("phi:capability-actions:query", data => {
		const query = data as { capabilityId?: string; actions?: unknown[] };
		if (query?.capabilityId === "computer" && Array.isArray(query.actions)) query.actions.push(
			{ verb: "check", description: "Check backend and permission state", run: check },
			{ verb: "stop", description: "Close the managed browser and release resources", run: stop },
		);
	});

	pi.registerTool(withSpecialistExposure(pi, {
		name: "computer",
		label: "Computer",
		description:
			"Run one JavaScript program against `cua` to operate a desktop app or browser page. " +
			"Use only when no CLI, API, or osascript path exists; say in one line why.\n\n" +
			API_DOC,
		promptSnippet: "Operate desktop apps and browser pages with one cua script",
		parameters: Params,
		executionMode: "sequential",

		async execute(toolCallId: string, rawParams: unknown, signal: AbortSignal | undefined, _onUpdate: AgentToolUpdateCallback<unknown> | undefined, ctx: ExtensionToolContext): Promise<AgentToolResult<unknown>> {
			const params = rawParams as Static<typeof Params>;
			const backend = await backendOnce();
			if (!backend) {
				return {
					content: [
						{
							type: "text",
							text: `The computer-use backend (${BACKEND}) failed to load; run npm install in the Phi folder.`,
						},
					],
					details: { value: null, actions: 0, events: [], error: `The computer-use backend (${BACKEND}) failed to load` },
					isError: true,
				};
			}

			const pix = await choosePix();
			if (!pix.app) {
				const report = await checkPermissions(tccOperations(pi));
				if (!report.ready) {
					const text = `${renderReport(report, HELPER_APP_PATH)}\n${pix.why}`;
					return { content: [{ type: "text", text }], details: { value: null, actions: 0, events: [], error: text }, isError: true };
				}
			}
			await macosHelper.use(pix.app);

			suppressChromeKeychainPrompt();
			await backend.ensureComputerUseSetup(ctx, signal);

			const runtime = createCuaRuntime({
				operations: bindOperations(backend, toolCallId, signal, ctx),
				screen: process.platform === "darwin" ? macScreenOperations(macDesk(pix.app)) : undefined,
				signal,
				budget: { ...DEFAULT_BUDGET, maxActions: params.maxActions ?? DEFAULT_BUDGET.maxActions },
				confirm:
					ctx.mode === "tui"
						? async (summary) => {
								// Nobody is there to confirm when brook is offline. Never seen him type (no question plugin here): ask.
								if (lastBrookMessage() !== undefined && !brookOnline()) { ctx.ui.notify?.(`User is offline: not allowed: ${summary}`, "warning"); return false; }
								return await ctx.ui.confirm("Irreversible action", `Allow: ${summary}?`);
							}
						: undefined,
			});

			const outcome = await runScript(params.script, runtime, signal);
			return {
				content: [{ type: "text", text: renderOutcome(outcome) }],
				details: {
					// Plain data only: a script can return live objects (an un-awaited Promise), which break session cloning.
					value: plainValue(outcome.value),
					actions: outcome.actions,
					events: outcome.events,
					error: outcome.error?.message,
				},
				isError: outcome.error !== undefined,
			};
		},

		renderCall(args, theme) {
			// Pi draws the call before it checks the arguments: a model may send any JSON (12-10 renderer table test: script: []).
			const script = typeof (args as { script?: unknown })?.script === "string" ? (args as { script: string }).script : "";
			const lines = [
				theme.fg("toolTitle", theme.bold("computer")) + callTitle(script, (hostServices(pi) as ComputerHost).computerVerbs).slice("computer".length),
				...scriptSummary(script).map((line) => theme.fg("muted", `  ${line}`)),
			];
			return new Text(lines.join("\n"), 0, 0);
		},

		renderResult(result, _options, theme, context) {
			const text = result.content?.[0]?.type === "text" ? result.content[0].text : "";
			const { title, body } = resultLines(text, result.details as { actions?: number; events?: import("./computer-api.ts").ScriptEvent[]; error?: string }, context.isError);
			const lines = [
				theme.fg(context.isError ? "error" : "muted", title),
				...body.map((line) => theme.fg(context.isError ? "error" : "text", `  ${line}`)),
			];
			return new Text(lines.join("\n"), 0, 0);
		},
	}));
}
