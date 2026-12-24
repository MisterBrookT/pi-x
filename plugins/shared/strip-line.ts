// brook 12-03: "The Mac must match the phone: the spinner shows only Pi's own text, and the waits, helpers, check time and
// 4u count go into one strip line under the messages, separated by spaces only, the same content as the phone."
// This builds that line for the Mac status row (plugins/footer); Phi's page has its own copy.

export interface StripInput {
	/** Running helpers (subagents). */
	helpers?: number;
	/** The status row's text (footer/status-text.ts): "Waiting on phi, 1 background job running, check 14:36". */
	status?: string;
	/** Running background jobs. */
	jobs?: number;
	/** Plugin parts after the jobs, as [inspector section, text] (the phone page: hooks 'stripParts'). */
	extra?: [string, string][];
	/** Questions waiting for brook's answer (0 or more). */
	questions?: number;
	/** Unfinished plan (the phone only: the Mac draws its own todo widget). */
	todo?: { done: number; total: number } | null;
}

/** The strip's parts, in order, as [inspector section, text]: '1 helper', '1 question', 'waiting on phi', 'check 14:36', '1 job', '13 4u', '1/3 todo'.
 * Counts in the status text ('1 background job running', '2 agents running') are dropped: the helper and job counts say them. */
export function stripParts(n: StripInput): [string, string][] {
	const p: [string, string][] = [], ps = String(n.status || "").split(/,\s*/).filter(Boolean);
	const ck = (ps.find(function (x) { return /^(next )?check \d\d:\d\d$/.test(x); }) || "").replace(/^next /, "");
	const wait = ps.filter(function (x) { return !/^(next )?check \d\d:\d\d$/.test(x) && !/^\d+ /.test(x); }).join(" ").replace(/\s*\([^()]*(\([^()]*\)[^()]*)*\)/g, "").replace(/^Waiting on /, "waiting on ").trim();
	if (n.helpers) p.push(["helpers", n.helpers + " helper" + (n.helpers === 1 ? "" : "s")]);
	if (n.questions) p.push(["question", n.questions + " question" + (n.questions === 1 ? "" : "s")]);
	if (wait) p.push(["waits", wait]);
	if (ck) p.push(["jobs", ck]);
	if (n.jobs) p.push(["jobs", n.jobs + " job" + (n.jobs === 1 ? "" : "s")]);
	p.push(...(n.extra || []));
	if (n.todo && n.todo.done < n.todo.total) p.push(["todo", n.todo.done + "/" + n.todo.total + " todo"]);
	return p;
}

/** The strip as one line: the parts joined by two spaces, no dots or commas. */
export function stripText(n: StripInput): string {
	return stripParts(n).map(function (x) { return x[1]; }).join("  ");
}

/** Parts another plugin adds to the strip (4u's count), by its id. */
const extraParts = (): Map<string, [string, string]> => ((globalThis as { __pixStripParts?: Map<string, [string, string]> }).__pixStripParts ??= new Map());
export const setStripPart = (id: string, part: [string, string] | null) => { if (part) extraParts().set(id, part); else extraParts().delete(id); };
export const stripExtra = (): [string, string][] => [...extraParts().values()];
