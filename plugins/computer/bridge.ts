import type { AgentToolResult, AgentToolUpdateCallback, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { applyOutputEnvelope, boundToolError } from "./output.ts";
import type { ActParams } from "./contract.ts";
import { performAct } from "./bridge-act-transaction.ts";
import { performEvaluateBrowser, performLaunchBrowser, performNavigateBrowser } from "./bridge-browser.ts";
import { performListWindows } from "./bridge-find.ts";
import { performExpandUi, performInspectUi, performObserve, performSearchUi } from "./bridge-observe.ts";
import { performReadText, performWaitFor } from "./bridge-read.ts";
import { ensureReady, persistOperation, resetSession, resourceScheduler, savedStates, throwIfAborted, trimOrUndefined } from "./bridge-session.ts";
import { currentPlatformBackend } from "./platform.ts";
import type { StateDetails } from "./bridge-types.ts";
export type { ActParams, EvaluateBrowserParams, ExpandUiParams, ImageMode, InspectUiParams, LaunchBrowserParams, FindParams, MouseButtonName, NavigateBrowserParams, ObserveParams, ObserveTargetParams, ReadTextParams, RootSelector, SearchUiParams, StateTargetParams, UiAction, WaitForParams } from "./contract.ts";

/** Start the helper and check its macOS permissions. Throws when one is missing. */
export async function ensureComputerUseReady(signal?: AbortSignal): Promise<void> {
	await ensureReady(signal);
}

/** The same for a person at the screen: a dialog asks for each missing permission. */
export async function setupComputerUse(ctx: ExtensionContext): Promise<void> {
	await currentPlatformBackend.setupPermissions(ctx);
}

/** Release handles and state owned by the current Pi session. */
export async function shutdownComputerUseSession(): Promise<void> {
	await resetSession();
}

async function executeTool<P, T>(params: P, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T> {
	const outputRef = trimOrUndefined((params as { ref?: string } | undefined)?.ref)?.startsWith("@o") === true;
	const requestedStateId = outputRef ? undefined : trimOrUndefined((params as { stateId?: string } | undefined)?.stateId);
	const stateRecord = requestedStateId ? savedStates.get(requestedStateId) : undefined;
	if (requestedStateId && !stateRecord) {
		throw new Error(`State '${requestedStateId}' is unavailable or was evicted. Observe the root again.`);
	}
	const operation = savedStates.hydrate(stateRecord);
	return await savedStates.operations.run(operation, async () => {
		await resourceScheduler.read("session-lifecycle", async () => await ensureReady(signal));
		throwIfAborted(signal);
		const result = await run();
		persistOperation(operation);
		return result;
	});
}

function makeToolExecutor<P, D>(tool: string, perform: (params: P, signal?: AbortSignal) => Promise<AgentToolResult<D>>) {
	return async (
		_toolCallId: string,
		params: P,
		signal: AbortSignal | undefined,
		_onUpdate: AgentToolUpdateCallback<D> | undefined,
		_ctx: ExtensionContext,
	): Promise<AgentToolResult<D>> => {
		try {
			return applyOutputEnvelope(tool, await executeTool(params, signal, () => perform(params, signal)));
		} catch (error) {
			throw boundToolError(tool, error);
		}
	};
}

export const executeFind = makeToolExecutor("find_roots", performListWindows);
export const executeReadText = makeToolExecutor("read_text", performReadText);
export const executeWaitFor = makeToolExecutor("wait_for", performWaitFor);
export const executeObserve = makeToolExecutor("observe_ui", performObserve);
export const executeSearchUi = makeToolExecutor("search_ui", performSearchUi);
export const executeExpandUi = makeToolExecutor("expand_ui", performExpandUi);
export const executeInspectUi = makeToolExecutor("inspect_ui", performInspectUi);
export const executeAct = makeToolExecutor<ActParams, StateDetails>("act_ui", performAct);
export const executeNavigateBrowser = makeToolExecutor("navigate_browser", performNavigateBrowser);
export const executeEvaluateBrowser = makeToolExecutor("evaluate_browser", performEvaluateBrowser);
export const executeLaunchBrowser = makeToolExecutor("launch_browser", performLaunchBrowser);
