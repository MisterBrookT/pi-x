// brook 11-10 ("one writer, i agree"): the only code that writes inbox.jsonl. The file is append-only and read by
// folding lines per id (parseInbox), so nothing ever rewrites it and an append can never be lost to a rewrite.
import { appendFileSync } from "node:fs";
import { paths } from "./proactive.ts";

/** Append one or more lines to the 4u inbox. */
export function appendInbox(lines: Record<string, unknown> | Record<string, unknown>[], dir?: string): void {
	const a = Array.isArray(lines) ? lines : [lines];
	if (a.length) appendFileSync(paths(dir).inbox, a.map(l => JSON.stringify(l)).join("\n") + "\n");
}
