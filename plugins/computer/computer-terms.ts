import { quietly } from "../shared/host-services.ts";
import { IRREVERSIBLE, MUTATING, labelForRef, type ComputerOperations, type ToolResultLike, type UiAction } from "./computer-api.ts";

export const psArgs = async (pid: number): Promise<string> => {
	const { execFile } = await import("node:child_process");
	return await new Promise((resolve) => execFile("ps", ["-o", "args=", "-p", String(pid)], { timeout: 3000 }, quietly((_e, out) => resolve(String(out ?? "")))));
};

export const textOf = (result: ToolResultLike | undefined): string =>
	(result?.content ?? [])
		.filter((part) => part?.type !== "image")
		.map((part) => part?.text ?? "")
		.filter(Boolean)
		.join("\n");

/**
 * Locate the successor state id in a backend result.
 *
 * Desktop observations report it as `details.capture.stateId` while browser
 * observations use a top-level `details.stateId`. Both shapes are real and both
 * are checked; falling back to the previous id would silently act against a
 * stale state, so a missing id is an error at the call site instead.
 */
export const stateIdOf = (result: ToolResultLike | undefined): string | undefined => {
	const details = result?.details as { stateId?: unknown; capture?: { stateId?: unknown } } | undefined;
	if (typeof details?.stateId === "string") return details.stateId;
	if (typeof details?.capture?.stateId === "string") return details.capture.stateId;
	return undefined;
};

export const summarizeActions = (actions: UiAction[]): string =>
	actions
		.map((a) => {
			const target = a.ref ?? (a.x !== undefined ? `(${a.x},${a.y})` : "focus");
			const payload = a.text !== undefined ? ` ${JSON.stringify(a.text)}` : a.keys ? ` ${a.keys.join("+")}` : "";
			return `${a.action} ${target}${payload}`.trim();
		})
		.join("; ");

/** True when an action batch reads as irreversible from its own description. */
export const isIrreversible = (actions: UiAction[], stateText: string): boolean =>
	actions.some((action) => {
		if (!MUTATING.has(action.action)) return false;
		if (action.action !== "press" && action.action !== "click") return false;
		const label = labelForRef(stateText, action.ref);
		return label !== undefined && IRREVERSIBLE.test(label);
	});

/** The backend's "no controlled window" refusal, which a rebind can recover. */
export const MISSING_TARGET_RE = /no current controlled window/i;

/** Backend errors that mean the window or page behind a state is gone or was replaced. */
export const STALE_RE = /not owned by a running app|\bis stale\b|is no longer available|was not found\. Call|not available in this session|no current controlled window/i;

/** Backend tool names the model cannot call, and the cua call that does the same thing. */
const CUA_NAMES: Array<[RegExp, string]> = [
	[/observe_ui\(\{ root: "@rN" \}\)/g, 'cua.look({ root: "@rN" })'],
	[/find_roots/g, "cua.look({ app })"],
	[/observe_ui\/inspect_ui/g, "state.look({ ref, inspect: true })"],
	[/observe_ui/g, "cua.look"],
	[/search_ui/g, "state.look({ query })"],
	[/expand_ui/g, "state.look({ ref })"],
	[/inspect_ui/g, "state.look({ ref, inspect: true })"],
	[/read_text/g, "state.look({ ref, read: true })"],
	[/wait_for/g, "state.look({ wait })"],
	[/navigate_browser/g, "state.navigate"],
	[/evaluate_browser/g, "state.eval"],
	[/launch_browser/g, "cua.look({ url })"],
];
/** Reword a backend message so it names cua calls, never backend tools. */
const cuaTerms = (text: string): string => CUA_NAMES.reduce((t, [re, to]) => t.replace(re, to), text);
const inCuaTerms = (result: ToolResultLike): ToolResultLike =>
	result?.content ? { ...result, content: result.content.map((p) => (typeof p?.text === "string" ? { ...p, text: cuaTerms(p.text) } : p)) } : result;
/** Wrap every backend call so its errors and text speak in cua terms. */
export const speakCua = (ops: ComputerOperations): ComputerOperations => {
	const out = { ...ops } as Record<string, unknown>;
	for (const [key, fn] of Object.entries(ops)) {
		if (typeof fn !== "function") continue;
		out[key] = async (params: unknown) => {
			try {
				return inCuaTerms(await (fn as (p: unknown) => Promise<ToolResultLike>)(params));
			} catch (error) {
				if (error instanceof Error) error.message = cuaTerms(error.message);
				throw error;
			}
		};
	}
	return out as unknown as ComputerOperations;
};
