import type { AgentToolResult, AgentToolUpdateCallback, ExtensionContext } from "@earendil-works/pi-coding-agent";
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
	const requestedStateId = trimOrUndefined((params as { stateId?: string } | undefined)?.stateId);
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

function makeToolExecutor<P, D>(perform: (params: P, signal?: AbortSignal) => Promise<AgentToolResult<D>>) {
	return async (
		_toolCallId: string,
		params: P,
		signal: AbortSignal | undefined,
		_onUpdate: AgentToolUpdateCallback<D> | undefined,
		_ctx: ExtensionContext,
	): Promise<AgentToolResult<D>> => {
		return await executeTool(params, signal, () => perform(params, signal));
	};
}

export const executeFind = makeToolExecutor(performListWindows);
export const executeReadText = makeToolExecutor(performReadText);
export const executeWaitFor = makeToolExecutor(performWaitFor);
export const executeObserve = makeToolExecutor(performObserve);
export const executeSearchUi = makeToolExecutor(performSearchUi);
export const executeExpandUi = makeToolExecutor(performExpandUi);
export const executeInspectUi = makeToolExecutor(performInspectUi);
export const executeAct = makeToolExecutor<ActParams, StateDetails>(performAct);
export const executeNavigateBrowser = makeToolExecutor(performNavigateBrowser);
export const executeEvaluateBrowser = makeToolExecutor(performEvaluateBrowser);
export const executeLaunchBrowser = makeToolExecutor(performLaunchBrowser);
