// The status wording, one place (one screen state, brook 11-09): the row above the input and the footer slot are built
// here from the plugin statuses and the placement table (screen-state.ts PLACE); footer/index.ts only renders them.
import { PLACE } from "../core/screen-state.ts";
import { talkQueueText, talkText } from "../core/talk.ts";
import { CHECK_STATUS } from "../shared/check-clock.ts";

const waitsText = (statuses: ReadonlyMap<string, string>) => noTime(statuses.get("phi-chat-waits"), statuses.has(CHECK_STATUS))?.replace(/\s*·\s*/g, ", ").replace(/\s{3,}/g, ", ").trim() || "";
// brook 11-11: one check clock per session; its one time ("check 21:44") ends the row, no per-plugin times.
const noTime = (t: string | undefined, one: boolean) => one ? t?.replace(/,?\s*(?:next check|check|look) \d\d:\d\d/g, "").trim() : t;
const workText = (statuses: ReadonlyMap<string, string>) => noTime(statuses.get("phi-background"), statuses.has(CHECK_STATUS))?.replace(/\s*·\s*/g, ", ").replace(/(\d+) job(s?)\b/, "$1 background job$2").replace(/\blook (\d)/, "next check $1").trim() || "";

/** The items the placement table puts in one slot, in a fixed order (talk, waits, jobs, health), joined with commas. @public */
export function placed(statuses: ReadonlyMap<string, string>, slot: "aboveInput" | "footer"): string | undefined {
	const P = PLACE(), waits = waitsText(statuses), text: Record<string, string> = { talk: talkText() || "", waits: [waits ? `Waiting on ${waits}` : "", statuses.get("phi-chat-stopped") || ""].filter(Boolean).join(", "), jobs: workText(statuses), health: statuses.get("phi-health") || "" };
	const parts = (["talk", "waits", "jobs", "health"] as const).filter(k => P[k] === slot).map(k => text[k]).filter(Boolean);
	if (parts.length && (waits || text.jobs) && statuses.get(CHECK_STATUS) && (P.waits === slot && waits || P.jobs === slot && text.jobs)) parts.push(statuses.get(CHECK_STATUS)!);
	// brook 11-11: talk mode's queue count, last on the row above the input, only when N>0.
	// (the chat plugin also sets the phi-talk-queue status, only so the row repaints when the count changes)
	if (slot === "aboveInput" && talkQueueText()) parts.push(talkQueueText());
	return parts.length ? parts.join(", ") : undefined;
}

/** The status row's text: waits first, then jobs; middle dots become commas. Undefined when nothing temporary runs.
 * Waits read the same here and on the Working row (brook 11-04): "Waiting on phi, phi-bell, next check 14:30". */
export function statusRowText(statuses: ReadonlyMap<string, string>): string | undefined {
	return placed(statuses, "aboveInput");
}

/** Footer line 2 notices: the footer slot (talk, health). Talk's "queue N" stays above the input. */
export function footerNotices(statuses: ReadonlyMap<string, string>): string | undefined {
	const parts = [placed(statuses, "footer")].filter(Boolean);
	return parts.length ? parts.join(", ") : undefined;
}
