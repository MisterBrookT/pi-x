import type { ChildProcess } from "node:child_process";
import type { FramePoints, HelperActPerformed, HelperActResult, PlatformDiagnostics } from "./platform-types.ts";
import type { PermissionStatus } from "./permissions.ts";
import type { CurrentTarget } from "./state.ts";

export type ExecutionVariant = "stealth" | "default";
export type DeliveryPolicy = "background" | "default" | "foreground";
export type ActOutcome = "worked" | "didnt" | "unknown";

export interface ExecutionTrace {
	strategy:
		| "look"
		| "act"
		| "wait"
		| "browser_open_location"
		| "cdp_navigate";
	variant?: ExecutionVariant;
	outcome?: ActOutcome;
	performed?: HelperActPerformed;
	error?: HelperActResult["error"];
	rootDelta?: HelperActResult["rootDelta"];
	actionCount?: number;
	verification?: {
		status: "verified" | "preexisting" | "failed";
		text?: string;
		role?: string;
		value?: string;
		gone?: boolean;
		timeoutMs: number;
	};
}

/** What a backend call tells the script beside its text (computer-terms.ts stateIdOf, computer-script.ts). */
export interface StateDetails {
	/** The state to act on next; absent when the call made none. */
	stateId?: string;
	/** state.eval: what the expression returned, whole. */
	value?: unknown;
	/** state.act: a check that failed after the action was sent; performAct throws it. */
	error?: ExecutionTrace["error"];
}

/** One root as cua.look({ app }) lists it. */
export interface WindowDetails {
	app: string;
	bundleId?: string;
	pid: number;
	kind: string;
	windowTitle: string;
	windowId?: number;
	windowRef: string;
	nativeWindowRef?: string;
	framePoints: FramePoints;
	scaleFactor: number;
	isMinimized: boolean;
	isOnscreen: boolean;
	isMain: boolean;
	isFocused: boolean;
	isModal: boolean;
	sheetCount?: number;
	role?: string;
	subrole?: string;
	pairing?: { confidence: "exact" | "high" | "low"; score: number };
	zOrder: number;
	score: number;
	url?: string;
}

export interface ResolvedTarget extends CurrentTarget {
	framePoints: FramePoints;
	scaleFactor: number;
	isMinimized: boolean;
	isOnscreen: boolean;
	isMain: boolean;
	isFocused: boolean;
}

export interface WindowRefRecord {
	ref: string;
	appName: string;
	bundleId?: string;
	pid: number;
	windowTitle: string;
	windowId?: number;
	nativeWindowRef?: string;
	framePoints: FramePoints;
	scaleFactor: number;
	isMinimized: boolean;
	isOnscreen: boolean;
	isMain: boolean;
	isFocused: boolean;
}

export interface RuntimeState {
	windowRefs: Map<string, WindowRefRecord>;
	windowRefByIdentity: Map<string, string>;
	browserRootByContext: Map<string, string>;
	browserContextByRoot: Map<string, string>;
	nextRootRefIndex: number;
	managedBrowser?: ChildProcess;
	managedBrowserCdpPort?: string;
	previousCdpPort?: string;
	permissionStatus?: PermissionStatus;
	helperDiagnostics?: PlatformDiagnostics;
	lastPermissionCheckAt: number;
}
