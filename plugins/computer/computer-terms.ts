import { quietly } from "../shared/host-services.ts";
import type { ComputerOperations, ToolResultLike, UiAction } from "./computer-api.ts";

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

/** The state a backend call made. A missing id is an error at the call site: falling back to the previous one would act on a stale state. */
export const stateIdOf = (result: ToolResultLike | undefined): string | undefined => {
	const id = (result?.details as { stateId?: unknown } | undefined)?.stateId;
	return typeof id === "string" ? id : undefined;
};

export const summarizeActions = (actions: UiAction[]): string =>
	actions
		.map((a) => {
			const target = a.ref ?? (a.x !== undefined ? `(${a.x},${a.y})` : "focus");
			const payload = a.text !== undefined ? ` ${JSON.stringify(a.text)}` : a.keys ? ` ${a.keys.join("+")}` : "";
			return `${a.action} ${target}${payload}`.trim();
		})
		.join("; ");

/** The backend's "no controlled window" refusal, which a rebind can recover. */
export const MISSING_TARGET_RE = /no current controlled window/i;

/** Backend errors that mean the window or page behind a state is gone or was replaced. */
export const STALE_RE = /not owned by a running app|\bis stale\b|is no longer available|was not found\. Call|not available in this session|no current controlled window/i;
