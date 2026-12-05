import type { ScreenOperations } from "./computer-screen.ts";

export interface ToolResultLike {
	content?: Array<{ type?: string; text?: string }>;
	details?: unknown;
}

/** The subset of the computer-use backend this surface needs. */
export interface ComputerOperations {
	find(params: { text?: string; app?: string; bundleId?: string; pid?: number; kind?: string }): Promise<ToolResultLike>;
	observe(params: { root?: string; mode?: string }): Promise<ToolResultLike>;
	search(params: { stateId?: string; text?: string; role?: string; capability?: string }): Promise<ToolResultLike>;
	expand(params: { stateId?: string; ref: string; depth?: number }): Promise<ToolResultLike>;
	inspect(params: { stateId?: string; ref: string }): Promise<ToolResultLike>;
	act(params: { stateId?: string; actions: UiAction[]; expect?: UiCondition }): Promise<ToolResultLike>;
	readText(params: { stateId?: string; ref: string; offset?: number }): Promise<ToolResultLike>;
	waitFor(params: Record<string, unknown>): Promise<ToolResultLike>;
	launchBrowser(params: { url?: string }): Promise<ToolResultLike>;
	navigateBrowser(params: { stateId?: string; url: string }): Promise<ToolResultLike>;
	evaluateBrowser(params: { stateId: string; expression: string }): Promise<ToolResultLike>;
}

export interface UiAction {
	action: "press" | "click" | "setText" | "typeText" | "keypress" | "scroll" | "drag" | "moveMouse";
	ref?: string;
	x?: number;
	y?: number;
	text?: string;
	keys?: string[];
	scrollX?: number;
	scrollY?: number;
	path?: Array<{ x: number; y: number }>;
	button?: "left" | "right" | "middle";
	clickCount?: number;
}

interface UiCondition {
	ref?: string;
	scopeRef?: string;
	text?: string;
	role?: string;
	value?: string;
	until?: "present" | "absent";
	timeoutMs?: number;
}

/** Actions that change the world. Everything else is a read. */
export const MUTATING = new Set(["press", "click", "setText", "typeText", "keypress", "drag"]);

/**
 * Labels whose activation causes an external side effect the user cannot take
 * back. Grouped after the categories in Codex's Computer Use confirmations
 * policy: deletion, third-party communication, financial action, permission and
 * credential changes, subscription changes, and software installation.
 *
 * This is a backstop, not the primary control. The judgement of when an action
 * is risky lives in the skill's policy, because a label alone cannot tell a
 * draft "Send" from a real one. The regex exists so a model that ignores the
 * policy still cannot silently transmit or destroy something.
 */
export const IRREVERSIBLE =
	/\b(send|reply|submit|post|publish|share|tweet|delet\w*|remove|discard|trash|erase|archive|unsend|revoke|cancel|pay|paying|payment|purchase|buy|checkout|order|transfer|withdraw|subscribe|unsubscribe|install\w*|uninstall\w*|sign\s?up|log\s?out|allow|grant|deny)\b/i;

export interface ScriptBudget {
	/** Hard cap on mutating actions per script run. */
	maxActions: number;
	/** Hard cap on backend calls of any kind per script run. */
	maxCalls: number;
	/**
	 * Wall-clock limit for one script.
	 *
	 * UI actions take over the pointer, the keyboard, and window focus, so a
	 * script that waits or loops for a long time makes the machine unusable and
	 * looks like a hang. Backend calls are cheap to count but say nothing about
	 * elapsed time: a single `waitFor` can block for a minute on its own.
	 */
	maxDurationMs?: number;
}

export const DEFAULT_BUDGET: ScriptBudget = { maxActions: 40, maxCalls: 200, maxDurationMs: 120_000 };

/** Raised when a script runs past its wall-clock budget or is cancelled. */
export class ScriptHaltedError extends Error {}

/**
 * Cap on managed browsers a single script may start.
 *
 * Each `launchBrowser` spawns a real Chrome with a fresh throwaway profile in
 * the temp directory. The backend only kills the browser it launched *last*, so
 * repeated launches leave orphaned windows behind and pile up profile
 * directories on disk. One browser per script is almost always what is meant;
 * a script that needs to revisit a page should navigate instead of relaunching.
 */
export const MAX_BROWSER_LAUNCHES = 1;

export interface ScriptEvent {
	kind: "call" | "action" | "log";
	name: string;
	detail?: string;
}

export class BudgetExceededError extends Error {}
export class ConfirmationRequiredError extends Error {}

/**
 * Turn a backend occlusion error into one actionable line.
 *
 * The backend refuses to press an element that something else covers on screen,
 * which is the right call: the click would otherwise land on the overlay. It
 * reports the blocker as a serialized property dictionary, so the useful part —
 * what is actually in the way — is buried in a few hundred characters of noise.
 * Observed blockers include macOS permission dialogs and open menus.
 */
export const describeOcclusion = (message: string): string | undefined => {
	if (!/Target is occluded/i.test(message)) return undefined;
	const value = /"value":\s*"([^"]+)"/.exec(message)?.[1]?.trim();
	const role = /"role":\s*"([^"]+)"/.exec(message)?.[1]?.trim();
	const title = /"title":\s*"([^"]+)"/.exec(message)?.[1]?.trim();
	const text = value || title;
	const blocker = text ? `"${text.length > 160 ? `${text.slice(0, 157)}...` : text}"` : role ? `a ${role}` : "another element";
	return [
		`Blocked: the target is covered on screen by ${blocker}.`,
		"Dismiss or handle what is on top, then cua.look again and retry.",
		"A dialog, menu, or permission prompt is the usual cause; scrolling the target into view helps when it is merely out of the visible area.",
	].join("\n");
};

/**
 * What an irreversible action must be aimed at. Checked right before the
 * action runs, in every mode: the window or chat title (AX outline or OCR
 * header) or the page URL must match, otherwise the action is refused.
 */
export interface ActTarget {
	title?: string;
	url?: string;
}

export class TargetMismatchError extends Error {}

export interface CuaApiOptions {
	operations: ComputerOperations;
	/** Screen mode (OCR + real input) for apps without an accessibility tree. */
	screen?: ScreenOperations;
	budget?: ScriptBudget;
	/** Called for every backend call and every log line, in order. */
	onEvent?: (event: ScriptEvent) => void;
	/**
	 * Gate for irreversible actions. Return true to allow. When omitted,
	 * irreversible actions are refused so a missing gate can never mean
	 * "allowed by default".
	 */
	confirm?: (summary: string) => Promise<boolean>;
	/** Set of already-approved summaries, so a loop asks once, not N times. */
	approved?: Set<string>;
	/** Cancellation from the host, checked before every backend call. */
	signal?: AbortSignal;
	/** Clock seam for tests. */
	now?: () => number;
	/** Command line of a pid, to tell the user's app from one the tool launched. Default: `ps`. */
	processArgs?: (pid: number) => Promise<string>;
}

/** How long a finished script waits for calls it forgot to await. */
export const SETTLE_GRACE_MS = 2_000;

/** Find the outline label for a ref, e.g. `@e9 button "Send"` -> `button "Send"`. */
export const labelForRef = (stateText: string, ref: string | undefined): string | undefined => {
	if (!ref) return undefined;
	const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`${escaped}\\b([^\\n]*)`).exec(stateText);
	return match ? match[1].trim() : undefined;
};

/** A saved UI state. Every read is answered from the cached outline. */
/** Options for `state.look`: one read call that replaces search / expand / inspect / read. */
export interface LookOptions {
	/** Find elements by text (was `search`). */
	query?: string;
	role?: string;
	capability?: string;
	/** Expand under a ref (was `expand`), or with `inspect: true` show its details (was `inspect`). */
	ref?: string;
	depth?: number;
	inspect?: boolean;
	/** Read the full text of a ref (was `read`). */
	read?: boolean;
	offset?: number;
	/** Wait for a condition first (was `waitFor`). */
	wait?: UiCondition;
}

/** Where `cua.look` points. */
interface LookTarget {
	app?: string;
	/** Exact process; use when two processes share an app name (brook's Chrome and a launched one). */
	pid?: number;
	/** Exact window (CGWindowID shown by roots). */
	windowId?: number;
	root?: string;
	url?: string;
	/** Re-bind a state id from an earlier call (was `cua.state`). */
	state?: string;
	mode?: "semantic" | "visual" | "fused" | "screen";
}

export interface CuaState {
	readonly id: string;
	readonly text: string;
	/** Read more from this state without a new capture. No options: the outline itself. */
	look(options?: LookOptions): Promise<string>;
	search(query: { text?: string; role?: string; capability?: string }): Promise<string>;
	expand(ref: string, depth?: number): Promise<string>;
	inspect(ref: string): Promise<string>;
	read(ref: string, offset?: number): Promise<string>;
	act(actions: UiAction | UiAction[], expect?: UiCondition, options?: { target?: ActTarget }): Promise<CuaState>;
	waitFor(condition: UiCondition): Promise<string>;
	navigate(url: string): Promise<CuaState>;
	eval(expression: string): Promise<unknown>;
}

export interface CuaApi {
	/** One entry point: an app, a window root, a URL (launches the browser), or an earlier state id. */
	look(target?: LookTarget): Promise<CuaState>;
	roots(query?: { text?: string; app?: string; bundleId?: string; pid?: number; kind?: string }): Promise<string>;
	observe(target?: { root?: string; app?: string; pid?: number; mode?: "semantic" | "visual" | "fused" | "screen" }): Promise<CuaState>;
	launchBrowser(url?: string): Promise<CuaState>;
	/**
	 * Rebind a stateId seen in an earlier call. The backend keeps saved states
	 * across tool calls, so a later script can continue from one without paying
	 * for a fresh observation.
	 */
	state(stateId: string): Promise<CuaState>;
}

export interface CuaRuntime {
	cua: CuaApi;
	log: (...values: unknown[]) => void;
	/** Ordered record of everything the script did. */
	events: ScriptEvent[];
	/** Mutating actions performed so far. */
	actionCount: () => number;
	/** Briefly wait for backend calls the script left un-awaited. */
	settle: (graceMs?: number) => Promise<void>;
}
