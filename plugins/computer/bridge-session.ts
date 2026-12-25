import { quietly } from "../shared/host-services.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { disconnectCdp } from "./cdp.ts";
import { nodeByRef, outlineNodeLabel, type Outline, type OutlineNode } from "./outline.ts";
import { clearStoredOutputs } from "./output.ts";
import type { ImageMode, UiAction } from "./contract.ts";
import { currentPlatformBackend } from "./platform.ts";
import type { NativeInputDelivery } from "./platform-types.ts";
import { ResourceScheduler } from "./runtime.ts";
import { SavedStates, type CurrentCapture, type CurrentTarget, type OperationState } from "./state.ts";
import type { CaptureResult } from "./bridge-look.ts";
import type { ActivationFlags, ComputerUseDetails, DeliveryPolicy, ExecutionTrace, ExecutionVariant, ResolvedTarget, RuntimeState } from "./bridge-types.ts";

const MISSING_TARGET_ERROR = "No current controlled window. Call observe_ui first to choose a target window.";
export const CURRENT_TARGET_GONE_ERROR =
	"The current controlled window is no longer available. Call observe_ui to choose a new target window.";

export const COMMAND_TIMEOUT_MS = 15_000;
export const LOOK_TIMEOUT_MS = 33_000;

const ACTION_SETTLE_MS = 280;

export const BROWSER_CONTEXT_PREFIX = "browser:";
export const MANAGED_BROWSER_READY_TIMEOUT_MS = 15_000;
export const AUTO_IMAGE_MAX_DIMENSION = 900;
export const EXPLICIT_IMAGE_MAX_DIMENSION = 1_600;
export const BROWSER_TRANSACTION_ACTIONS = new Set<UiAction["action"]>(["press", "click", "setText", "typeText", "keypress", "scroll", "drag", "moveMouse"]);

export const runtimeState: RuntimeState = {
	lastPermissionCheckAt: 0,
	windowRefs: new Map(),
	windowRefByIdentity: new Map(),
	browserRootByContext: new Map(),
	browserContextByRoot: new Map(),
	nextRootRefIndex: 1,
};

export const savedStates = new SavedStates();
// One object for good: under jiti (Pi's loader) an importing file never sees a new value of an `export let`.
export const resourceScheduler = new ResourceScheduler();

export function operationState(): OperationState {
	return savedStates.current();
}

export function desktopResourceKey(target: Pick<CurrentTarget, "pid">): string {
	return `desktop-pid:${target.pid}`;
}

export function persistOperation(state: OperationState): void {
	if (!state.currentTarget || !state.currentCapture || !state.currentLook || !state.currentOutline) return;
	const resourceKey = state.resourceKey ?? desktopResourceKey(state.currentTarget);
	const epoch = state.epoch ?? resourceScheduler.epoch(resourceKey);
	savedStates.saveDesktop(state, resourceKey, epoch);
}

/** Release handles and state owned by the current Pi session. */
export async function resetSession(): Promise<void> {
	await resourceScheduler.close();
	resourceScheduler.reopen();
	disconnectCdp();

	const managedBrowser = runtimeState.managedBrowser;
	runtimeState.managedBrowser = undefined;
	if (managedBrowser) {
		managedBrowser.kill("SIGTERM");
		managedBrowser.unref();
	}
	if (runtimeState.managedBrowserCdpPort && process.env.PI_COMPUTER_USE_CDP_PORT === runtimeState.managedBrowserCdpPort) {
		if (runtimeState.previousCdpPort === undefined) delete process.env.PI_COMPUTER_USE_CDP_PORT;
		else process.env.PI_COMPUTER_USE_CDP_PORT = runtimeState.previousCdpPort;
	}
	runtimeState.managedBrowserCdpPort = undefined;
	runtimeState.previousCdpPort = undefined;

	savedStates.clear();
	clearStoredOutputs();
	runtimeState.windowRefs.clear();
	runtimeState.windowRefByIdentity.clear();
	runtimeState.browserRootByContext.clear();
	runtimeState.browserContextByRoot.clear();
	runtimeState.nextRootRefIndex = 1;
	runtimeState.permissionStatus = undefined;
	runtimeState.helperDiagnostics = undefined;
	runtimeState.lastPermissionCheckAt = 0;
}

export function nativeInputDelivery(policy: DeliveryPolicy): NativeInputDelivery {
	return policy === "foreground" ? "hid" : "pid";
}

export function executionTrace(
	strategy: ExecutionTrace["strategy"],
	variant: ExecutionVariant,
	metadata: Omit<ExecutionTrace, "strategy" | "variant"> = {},
): ExecutionTrace {
	return {
		strategy,
		variant,
		...metadata,
	};
}

export function settleMsForExecution(execution: ExecutionTrace): number {
	// Any deltaSource means the helper already awaited UI quiescence; the
	// bridge must not double-pay with its own settle sleep.
	if (execution.performed?.deltaSource) return 0;
	if (execution.variant === "stealth") {
		switch (execution.strategy) {
			case "browser_open_location":
				return 120;
			default:
				return 120;
		}
	}
	return ACTION_SETTLE_MS;
}

export function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new Error("Operation aborted.");
	}
}

export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	if (ms <= 0) return;
	throwIfAborted(signal);

	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(quietly(() => {
			cleanup();
			resolve();
		}), ms);

		const onAbort = () => {
			cleanup();
			reject(new Error("Operation aborted."));
		};

		const cleanup = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
		};

		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

export async function withWindowWriteLock<T>(target: ResolvedTarget | CurrentTarget, work: () => Promise<T>): Promise<T> {
	const state = operationState();
	const key = desktopResourceKey(target);
	const baseEpoch = state.epoch ?? resourceScheduler.epoch(key);
	const result = await resourceScheduler.write(key, baseEpoch, async (nextEpoch) => {
		state.resourceKey = key;
		state.epoch = nextEpoch;
		return await work();
	});
	return result.value;
}


export function trimOrUndefined(value: string | undefined): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeText(value: string | undefined): string {
	return (value ?? "").trim().toLowerCase();
}

export function outlineNodeCenter(node: OutlineNode): { x: number; y: number } {
	if (!node.rect) {
		throw new Error(`Outline ref '${node.ref}' has no full-look coordinates after scoped expansion. Re-observe for coordinates.`);
	}
	return { x: node.rect.x + node.rect.w / 2, y: node.rect.y + node.rect.h / 2 };
}

export function validateStateId(stateId?: string): CurrentCapture {
	const state = operationState();
	if (!state.currentCapture) {
		throw new Error("No observation state is available. Call observe_ui first.");
	}
	const supplied = stateId;
	if (supplied && state.currentCapture.stateId !== supplied) {
		throw new Error(
			`Stale state '${supplied}'. The active operation state is '${state.currentCapture.stateId}'. Observe the root again and retry.`,
		);
	}
	const stateTarget = state.currentStateTarget;
	if (stateTarget && state.currentTarget && (stateTarget.pid !== state.currentTarget.pid || stateTarget.windowId !== state.currentTarget.windowId)) {
		throw new Error("The latest state belongs to a different window. Call observe_ui for the target window and retry.");
	}
	return state.currentCapture;
}

export function formatOutlineNodeLabel(node: OutlineNode): string {
	const label = outlineNodeLabel(node) || "(unlabeled)";
	const identifier = node.identifier ? ` id=${JSON.stringify(node.identifier)}` : "";
	const capabilities = [
		node.canSetValue ? "setValue" : undefined,
		node.canPress ? "press" : undefined,
		node.canFocus ? "focus" : undefined,
		node.canScroll ? "scroll" : undefined,
		node.canIncrement || node.canDecrement ? "adjust" : undefined,
		node.pictureOnly ? "pictureOnly" : undefined,
	].filter((item): item is string => Boolean(item));
	return `${node.ref} ${node.role}${node.subrole ? `/${node.subrole}` : ""}${identifier} ${JSON.stringify(label)}${capabilities.length ? ` [${capabilities.join(",")}]` : ""}`;
}

export function outlineNodeByRef(ref: string): OutlineNode {
	const state = operationState();
	const outline = state.currentOutline;
	const node = outline ? nodeByRef(outline, ref) : undefined;
	if (!node) {
		const windowHint = state.currentTarget?.windowRef ? `({ root: "${state.currentTarget.windowRef}" })` : "";
		throw new Error(`Outline ref '${ref}' is stale or not available for the latest state. Call observe_ui${windowHint} again and choose a current @e ref.`);
	}
	return node;
}

export function wireRefForNode(node: OutlineNode): string {
	if (node.pictureOnly || !node.wireRef) {
		throw new Error(`Outline ref '${node.ref}' is pictureOnly and has no semantic element. It can be clicked by coordinates, but semantic-only actions are not available.`);
	}
	return node.wireRef;
}

export function imageFallbackReason(
	tool: string,
	result: CaptureResult,
	imageMode: ImageMode = "auto",
): { reason: NonNullable<ComputerUseDetails["imageReason"]>; message: string } | undefined {
	if (imageMode === "never") return undefined;
	if (imageMode === "always") return { reason: "fallback_recovery", message: "An image was requested explicitly for visual verification." };
	const outline = result.outline;
	const labeled = outline.nodes.filter((node) => outlineNodeLabel(node)).length;
	if (outline.nodes.length < 3) {
		return { reason: "sparse_ax_targets", message: "Only a few outline nodes were found, so the look image is attached for context." }
	}
	if (labeled * 3 < outline.nodes.length) {
		return { reason: "unlabeled_ax_targets", message: "Most outline nodes are unlabeled, so the look image is attached for context." }
	}
	if (tool === "wait" && currentPlatformBackend.isBrowserApp(result.target.appName, result.target.bundleId)) {
		return { reason: "browser_wait_verification", message: "Browser content may have changed visually during wait, so an image is attached for fallback." }
	}
	return undefined
}

export function currentTargetOrThrow(): CurrentTarget {
	const target = operationState().currentTarget;
	if (!target) {
		throw new Error(MISSING_TARGET_ERROR);
	}
	return target;
}

export function emptyActivation(): ActivationFlags {
	return { activated: false, unminimized: false, raised: false };
}

export async function ensureReady(ctx: ExtensionContext, signal?: AbortSignal): Promise<void> {
	throwIfAborted(signal);
	const ready = await currentPlatformBackend.ensureReady(
		ctx,
		{
			permissionStatus: runtimeState.permissionStatus,
			lastPermissionCheckAt: runtimeState.lastPermissionCheckAt,
			helperDiagnostics: runtimeState.helperDiagnostics,
		},
		signal,
	);
	runtimeState.permissionStatus = ready.permissionStatus;
	runtimeState.lastPermissionCheckAt = ready.lastPermissionCheckAt;
	runtimeState.helperDiagnostics = ready.helperDiagnostics;
}

