// tools 2026-12-26: a subagent on Auto hides which model did the work. Its result names it, and says once when it moved and
// why. The child writes each move, and a refused login of a model it was given, as a `phi-model-note` entry (account/chain.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAuto } from "../shared/auto-model.ts";
import { MODEL_NOTE } from "../shared/session-role.ts";
import { autoStep, runsDir, shortModelName } from "./subagent-widget.ts";

interface Run { runId?: string; agent?: string; workflowKey?: string; childRuns?: Run[] }
interface Step { model?: string; requestedModel?: string; sessionFile?: string }

function notes(sessionFile: string | undefined): string[] {
	if (!sessionFile) return [];
	try {
		return readFileSync(sessionFile, "utf8").split("\n").filter(l => l.includes(`"customType":"${MODEL_NOTE}"`))
			.flatMap(l => { const e = JSON.parse(l) as { customType?: string; data?: { text?: string } }; return e.customType === MODEL_NOTE && e.data?.text ? [e.data.text] : []; });
	} catch { return []; }
}

function noteOf(runId: string | undefined): string | undefined {
	if (!runId) return undefined;
	let step: Step | undefined;
	try { step = (JSON.parse(readFileSync(join(runsDir(), runId, "status.json"), "utf8")) as { steps?: Step[] }).steps?.[0]; } catch { return undefined; }
	const said = notes(step?.sessionFile);
	return [...(autoStep(step) && !isAuto(step?.model) ? [`auto: ${shortModelName(step?.model)}`] : []), ...said].join("; ") || undefined;
}

/** pi-subagents' notice of a finished run, with its model line in `details.modelNote`. Never in the text: pi-subagents knows a notice by its
 *  exact text, and one it does not find again is sent again at every restart (tools 2026-12-26). */
export function withModelNote<T extends { customType?: string; content?: unknown; details?: unknown }>(m: T): T {
	const runs = (m.details as { runs?: Run[] } | undefined)?.runs;
	if (m.customType !== "subagent-notify" || typeof m.content !== "string" || !runs?.length) return m;
	const children = runs.flatMap(r => r.childRuns?.length ? r.childRuns : [r]);
	const lines = children.flatMap(c => { const note = noteOf(c.runId); return note ? [`Model${children.length > 1 ? ` of ${c.workflowKey ?? c.agent}` : ""}: ${note}`] : []; });
	if (!lines.length) return m;
	return { ...m, details: { ...(m.details as object), modelNote: lines.join("\n") } };
}
