import path from "node:path";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";
import { outcomeAfterCheck, outcomeAfterObservedValues, prepareAction, type ActionState, type PreparedAction } from "./actions.ts";
import { cdpClickForContext, cdpDragForContext, cdpKeypressForContext, cdpMouseForContext, cdpScrollForContext, cdpSnapshotForContext, cdpTypeFocusedForContext, cdpTypeForContext } from "./cdp.ts";
import { noteAfterAct } from "./note.ts";
import { nodeByRef, restoreOutline, type LookResponse } from "./outline.ts";
import type { ActParams, UiAction } from "./contract.ts";
import { toFiniteNumber } from "./coerce.ts";
import { currentPlatformBackend } from "./platform.ts";
import type { PlatformRoot as HelperWindow } from "./platform-types.ts";
import type { OperationState } from "./state.ts";
import { currentLookOrThrow, ensurePointIsInLookImage, helperAct } from "./bridge-act.ts";
import { browserContextForOperation, browserSnapshotTarget, refreshBrowserSnapshot, withBrowserWrite } from "./bridge-browser.ts";
import { buildToolResult, captureCurrentTarget, noteWindowForTarget } from "./bridge-look.ts";
import { conditionScopeNode, outlineConditionPresent, platformRole, validateCondition } from "./bridge-read.ts";
import { AUTO_IMAGE_MAX_DIMENSION, BROWSER_TRANSACTION_ACTIONS, executionTrace, operationState, outlineNodeByRef, outlineNodeCenter, settleMsForExecution, sleep, trimOrUndefined, validateStateId, wireRefForNode, withWindowWriteLock } from "./bridge-session.ts";
import type { ActOutcome, BrowserObservationDetails, ComputerUseDetails, ExecutionTrace, ResolvedTarget, TerminalDesktopActionDetails } from "./bridge-types.ts";
import { ensureTargetWindowId, nativeWindowRequest, resolveCurrentTarget } from "./bridge-windows.ts";

function prepareUiAction(action: UiAction, state: ActionState, look: LookResponse): PreparedAction {
	return prepareAction(action, state, {
		image: look.image,
		node: outlineNodeByRef,
		center: outlineNodeCenter,
		validatePoint: (x, y, label) => ensurePointIsInLookImage(x, y, look, label),
	});
}

async function dispatchUiAction(action: UiAction, target: ResolvedTarget, look: LookResponse, state: ActionState, signal?: AbortSignal): Promise<ExecutionTrace> {
	const prepared = prepareUiAction(action, state, look);
	if (prepared.action === "wait") {
		await sleep(prepared.params.ms, signal);
		return executionTrace("wait", "stealth", { outcome: "worked" });
	}
	const trace = await helperAct(target, prepared, signal);
	if ((prepared.establishesFocus || (prepared.action === "click" && "x" in prepared.target))) {
		state.currentFocus = true;
	}
	return trace;
}

async function dispatchUiTransaction(actions: UiAction[], target: ResolvedTarget, look: LookResponse, signal?: AbortSignal): Promise<ExecutionTrace> {
	const steps: ExecutionTrace[] = [];
	const actionState: ActionState = { currentFocus: false };
	for (const action of actions) {
		const step = await dispatchUiAction(action, target, look, actionState, signal);
		steps.push(step);
		if (step.outcome === "didnt") break;
	}
	return aggregateExecutions(steps);
}

function aggregateExecutions(steps: ExecutionTrace[]): ExecutionTrace {
	const outcomes = steps.map((step) => step.outcome);
	const outcome: ActOutcome = outcomes.includes("didnt") ? "didnt" : outcomes.includes("unknown") ? "unknown" : "worked";
	const fallback = steps.find((step) => step.escalatedToForeground);
	return executionTrace("act", steps.every((step) => step.variant === "stealth") ? "stealth" : "default", {
		outcome,
		steps,
		actionCount: steps.length,
		rootDelta: steps.flatMap((step) => step.rootDelta ?? []),
		backgroundFirst: true,
		escalatedToForeground: Boolean(fallback),
		escalationReason: fallback?.escalationReason,
		backgroundAttempt: fallback?.backgroundAttempt,
	});
}

function exactPlatformRootMatchesTarget(root: HelperWindow, target: ResolvedTarget): boolean {
	if (root.pid !== target.pid) return false;
	const nativeRefMatches = Boolean(target.nativeWindowRef && (root.rootRef === target.nativeWindowRef || root.windowRef === target.nativeWindowRef));
	const windowIdMatches = target.windowId > 0 && root.windowId === target.windowId;
	return nativeRefMatches || windowIdMatches;
}

function clearDesktopOperationState(state: OperationState): void {
	state.currentTarget = undefined;
	state.currentCapture = undefined;
	state.currentStateTarget = undefined;
	state.currentLook = undefined;
	state.currentOutline = undefined;
	state.currentNote = undefined;
}

async function terminalDesktopActionResult(
	target: ResolvedTarget,
	baseStateId: string,
	execution: ExecutionTrace,
	error: unknown,
	condition?: ReturnType<typeof validateCondition>,
): Promise<AgentToolResult<TerminalDesktopActionDetails>> {
	let exactRootAvailable: boolean | undefined;
	try {
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const roots = await currentPlatformBackend.listRoots({ pid: target.pid });
			exactRootAvailable = roots.some((root) => exactPlatformRootMatchesTarget(root, target));
			if (exactRootAvailable) break;
			if (attempt < 2) await sleep(75);
		}
	} catch {
		// A failed identity probe cannot prove that the root closed.
	}
	const targetClosed = exactRootAvailable === false;
	if (targetClosed && !(execution.rootDelta ?? []).some((delta) => delta.change === "closed" && delta.pid === target.pid && (delta.ref === target.windowRef || delta.ref === target.nativeWindowRef))) {
		execution.rootDelta = [
			...(execution.rootDelta ?? []),
			{
				change: "closed",
				kind: "window",
				ref: target.windowRef,
				title: target.windowTitle,
				pid: target.pid,
				metadata: { source: "post_action_identity_probe" },
			},
		];
	}
	if (targetClosed && condition) {
		const verificationStatus = condition.gone ? "verified" : "failed";
		execution.verification = {
			status: verificationStatus,
			text: condition.text,
			role: condition.role,
			value: condition.value,
			gone: condition.gone || undefined,
			timeoutMs: condition.timeoutMs,
		};
		execution.outcome = outcomeAfterCheck(execution.outcome ?? "unknown", verificationStatus);
		if (verificationStatus === "failed") {
			execution.error = {
				code: "postcondition_failed",
				message: "The source root closed before the requested presence or value postcondition could be verified.",
			};
		}
	}
	const status = targetClosed ? "target_closed" : "post_action_observation_failed";
	const code = targetClosed ? "target_closed" : "post_action_observation_failed";
	const message = error instanceof Error ? error.message : String(error);
	clearDesktopOperationState(operationState());
	const details: TerminalDesktopActionDetails = {
		tool: "act_ui",
		status,
		baseStateId,
		target: {
			app: target.appName,
			bundleId: target.bundleId,
			pid: target.pid,
			windowTitle: target.windowTitle,
			windowId: target.windowId,
			windowRef: target.windowRef,
			nativeWindowRef: target.nativeWindowRef,
		},
		execution,
		error: { code, message },
	};
	const result = targetClosed
		? `The action was delivered, and its source root ${target.appName} — ${target.windowTitle} closed before a successor observation could be captured.`
		: `The action was delivered, but its source root ${target.appName} — ${target.windowTitle} could not be observed afterward: ${message}`;
	return {
		content: [{ type: "text", text: `${result}\nNo successor state was created. Call find_roots, then observe_ui to continue.` }],
		details,
	};
}

async function performDesktopTransaction(params: ActParams, actions: UiAction[], signal?: AbortSignal): Promise<AgentToolResult<ComputerUseDetails | TerminalDesktopActionDetails>> {
	const state = operationState();
	state.currentImageMode = "auto";
	validateStateId(params.stateId);
	const look = currentLookOrThrow();
	const baseView = { stateId: state.currentCapture!.stateId, outline: state.currentOutline! };
	const condition = params.expect ? validateCondition(params.expect) : undefined;
	const scopeNode = condition ? conditionScopeNode(look.parsedOutline!, condition) : undefined;
	const target = await ensureTargetWindowId(await resolveCurrentTarget(signal), signal);
	const noteBefore = state.currentNote;
	return await withWindowWriteLock(target, async () => {
		const execution = await dispatchUiTransaction(actions, target, look, signal);
		const executedActions = actions.slice(0, execution.actionCount ?? actions.length);
		try {
			if (condition) {
				const { text: expectedText, role: expectedRole, value: expectedValue, scopeExact, gone, timeoutMs } = condition;
				const beforePresent = outlineConditionPresent(look.parsedOutline!, condition);
				const desiredWasPreexisting = beforePresent !== gone;
				const verification = await currentPlatformBackend.waitFor({
					...nativeWindowRequest(target),
					lookId: look.parsedOutline!.lookId,
					text: expectedText,
					role: platformRole(look.parsedOutline!, expectedRole),
					value: expectedValue,
					scopeRef: scopeNode ? wireRefForNode(scopeNode) : undefined,
					scopeExact,
					gone,
					timeoutMs,
				}, { signal, timeoutMs: timeoutMs + 2_000 });
				execution.verification = {
					status: verification.found ? (desiredWasPreexisting ? "preexisting" : "verified") : "failed",
					text: expectedText,
					role: expectedRole,
					value: expectedValue,
					gone: gone || undefined,
					timeoutMs,
				};
				execution.outcome = outcomeAfterCheck(execution.outcome ?? "unknown", execution.verification.status);
				if (!verification.found) {
					execution.error = {
						code: "postcondition_failed",
						message: `The action was delivered but its postcondition was not satisfied within ${timeoutMs}ms.`,
					};
				}
			} else {
				await sleep(settleMsForExecution(execution), signal);
			}
			const capture = await captureCurrentTarget(signal, "auto", AUTO_IMAGE_MAX_DIMENSION, target);
			execution.outcome = outcomeAfterObservedValues(execution.outcome ?? "unknown", executedActions, (ref) => nodeByRef(capture.outline, ref)?.value);
			for (const action of executedActions) {
				state.currentNote = noteAfterAct(state.currentNote ?? noteBefore, action.ref, capture.outline, { window: noteWindowForTarget(capture.target, capture.look), rootDelta: execution.rootDelta });
			}
			return await buildToolResult("act_ui", `Executed ${executedActions.length} checked UI action${executedActions.length === 1 ? "" : "s"} in ${target.appName} — ${target.windowTitle}. Returned state ${capture.capture.stateId}.`, capture, execution, signal, state.currentImageMode, baseView);
		} catch (error) {
			if (signal?.aborted) {
				clearDesktopOperationState(state);
				throw error;
			}
			return await terminalDesktopActionResult(target, baseView.stateId, execution, error, condition);
		}
	});
}

async function performBrowserTransaction(params: ActParams, actions: UiAction[], signal?: AbortSignal): Promise<AgentToolResult<BrowserObservationDetails>> {
	const contextId = browserContextForOperation();
	if (!contextId) throw new Error("Browser transaction requires a browser observation state.");
	const baseSnapshot = operationState().browserSnapshot;
	if (!baseSnapshot) throw new Error("Browser transaction requires a complete base observation.");
	const baseView = { stateId: baseSnapshot.snapshotId, outline: baseSnapshot.outline };
	const condition = params.expect ? validateCondition(params.expect) : undefined;
	if (condition) conditionScopeNode(restoreOutline(baseSnapshot.outline), condition);
	const prepared = actions.map((action) => {
		if (!BROWSER_TRANSACTION_ACTIONS.has(action.action)) throw new Error(`Browser transactions do not support '${action.action}'.`);
		if (action.action === "click" && action.ref && action.button && action.button !== "left") throw new Error("Browser ref clicks support only the left button; use coordinate clicks for right or middle buttons.");
		const target = browserSnapshotTarget(params.stateId, trimOrUndefined(action.ref));
		if ((action.action === "press" || action.action === "setText" || (action.action === "click" && action.ref) || (action.action === "typeText" && action.ref)) && !Number.isFinite(target?.backendNodeId)) {
			throw new Error(`Browser ${action.action} requires an actionable @e ref owned by ${params.stateId}.`);
		}
		if (action.ref && (!target || target.contextId !== contextId)) throw new Error(`Browser ${action.action} ref must be owned by ${params.stateId}.`);
		return { action, target };
	});
	return await withBrowserWrite(contextId, async () => {
		for (const { action, target } of prepared) {
			let worked = false;
			if (action.action === "press" || (action.action === "click" && action.ref)) {
				worked = true;
				for (let count = 0; count < (action.clickCount ?? 1); count += 1) worked = await cdpClickForContext(contextId, target!.backendNodeId!) && worked;
			} else if (action.action === "click") {
				worked = await cdpMouseForContext(contextId, action.x!, action.y!, "mousePressed", action.button ?? "left", action.clickCount ?? 1)
					&& await cdpMouseForContext(contextId, action.x!, action.y!, "mouseReleased", action.button ?? "left", action.clickCount ?? 1);
			} else if (action.action === "setText") worked = await cdpTypeForContext(contextId, target!.backendNodeId!, action.text ?? "", true);
			else if (action.action === "typeText") worked = target?.backendNodeId
				? await cdpTypeForContext(contextId, target.backendNodeId, action.text ?? "", false)
				: await cdpTypeFocusedForContext(contextId, action.text ?? "");
			else if (action.action === "keypress") worked = await cdpKeypressForContext(contextId, action.keys ?? []);
			else if (action.action === "scroll") worked = await cdpScrollForContext(contextId, toFiniteNumber(action.scrollX, 0), toFiniteNumber(action.scrollY, 0), target?.backendNodeId);
			else if (action.action === "drag") worked = await cdpDragForContext(contextId, normalizeActionPath(action.path));
			else if (action.action === "moveMouse") worked = await cdpMouseForContext(contextId, action.x!, action.y!, "mouseMoved");
			if (!worked) throw new Error("The browser root became unavailable during the action transaction. Observe it again.");
		}
		if (condition) {
			const deadline = Date.now() + condition.timeoutMs;
			let satisfied = false;
			do {
				const snapshot = await cdpSnapshotForContext(contextId);
				if (!snapshot) throw new Error(`Browser root '${contextId}' is no longer available. Observe it again.`);
				const present = outlineConditionPresent(restoreOutline(snapshot.outline), condition);
				satisfied = present !== condition.gone;
				if (!satisfied) await sleep(100, signal);
			} while (!satisfied && Date.now() < deadline);
			if (!satisfied) throw new Error(`The browser action was delivered but its postcondition was not satisfied within ${condition.timeoutMs}ms.`);
		}
		return await refreshBrowserSnapshot(contextId, "act_ui", baseView);
	});
}

function normalizeActionPath(path: UiAction["path"]): Array<{ x: number; y: number }> {
	return (path ?? []).map((point) => Array.isArray(point) ? { x: toFiniteNumber(point[0], 0), y: toFiniteNumber(point[1], 0) } : { x: toFiniteNumber(point.x, 0), y: toFiniteNumber(point.y, 0) });
}

function validateActionTarget(action: UiAction): void {
	const hasRef = Boolean(trimOrUndefined(action.ref));
	const hasX = Number.isFinite(action.x);
	const hasY = Number.isFinite(action.y);
	if (hasX !== hasY) throw new Error(`${action.action} coordinates require both x and y.`);
	const hasPoint = hasX && hasY;
	if ((action.action === "click" || action.action === "moveMouse") && hasRef === hasPoint) {
		throw new Error(`${action.action} requires exactly one target: ref or x/y coordinates.`);
	}
	if (action.action === "press" && !hasRef) throw new Error("press requires an actionable ref.");
	if (action.action === "scroll" && toFiniteNumber(action.scrollX, 0) === 0 && toFiniteNumber(action.scrollY, 0) === 0) throw new Error("scroll requires a non-zero scrollX or scrollY delta.");
	if (action.clickCount !== undefined && (!Number.isInteger(action.clickCount) || action.clickCount < 1 || action.clickCount > 3)) throw new Error("clickCount must be an integer from 1 to 3.");
}

export async function performAct(params: ActParams, signal?: AbortSignal): Promise<AgentToolResult<ComputerUseDetails | TerminalDesktopActionDetails | BrowserObservationDetails>> {
	const actions = Array.isArray(params.actions) ? params.actions : [];
	if (actions.length === 0) throw new Error("act_ui.actions must contain at least one action.");
	if (actions.length > 20) throw new Error("act_ui supports at most 20 actions per transaction.");
	for (const action of actions) validateActionTarget(action);
	if (operationState().contextId) return await performBrowserTransaction(params, actions, signal);
	const result = await performDesktopTransaction(params, actions, signal);
	// Thrown here, not inside the transaction: its catch would report a window that could not be observed.
	const failed = result.details.execution.error;
	if (failed?.code === "postcondition_failed") throw new Error(`${failed.message} Look again before acting: the action itself was sent.`);
	return result;
}
