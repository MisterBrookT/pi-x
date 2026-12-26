// 4u's memory, as the footer and phone see it: how many lines were added since brook last looked.
// Used by the 4u plugin (the memory view and its badge).
import { readFileSync } from "node:fs";
import { getMeta, setMeta } from "./db.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { userPhi } from "../shared/phi-home.ts";

const proactiveDir = () => process.env.PHI_PROACTIVE_DIR ?? join(userPhi(), "proactive");
// brook 11-20: when brook last looked is foryou.db meta `memory_seen` (was memory-seen.json).
export const memorySeenAt = (dir = proactiveDir()): string => getMeta("memory_seen", dir) ?? "";
export const markMemorySeen = (dir = proactiveDir(), now = new Date()) => setMeta("memory_seen", now.toISOString(), dir);
/** Lines added to memory.log after the last look. */
export function memoryUnseen(dir = proactiveDir()): number {
	let text = ""; try { text = readFileSync(join(dir, "memory.log"), "utf8"); } catch { return 0; }
	const seen = memorySeenAt(dir);
	return text.split("\n").filter(l => / \S+ \+ /.test(l) && l.slice(0, l.indexOf(" ")) > seen).length;
}
