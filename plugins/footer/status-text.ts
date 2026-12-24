// The status wording, one place (one screen state, brook 11-09): the row above the input and the footer slot are built
// here from the plugin statuses and the placement table (screen-state.ts PLACE); footer/index.ts only renders them.
import type { StatusPart } from "../shared/screen-parts.ts";
import { hostBridge, hostServices } from "../shared/host-services.ts";
import { CHECK_STATUS } from "../shared/check-clock.ts";

type PlaceItem = "talk" | "waits" | "health" | "jobs";
type Slot = "aboveInput" | "footer";
/** What the Phi app lends the status wording (footer/host.ts): talk mode. */
export interface StatusHost { talkText(): string; talkQueueText(): string }
/** Plain Pi: waits and jobs above the input, health in the footer (talk mode is the Phi app's). */
const DEFAULT_PLACE: Record<PlaceItem, Slot> = { talk: "footer", waits: "aboveInput", health: "footer", jobs: "aboveInput" };
const bridge = hostBridge<StatusHost>("footer");
/** Ask the host again whenever the session (re)starts: it may load after this plugin. */
export const bindStatusHost = (pi: Parameters<typeof bridge.bind>[0]) => { owner = pi; bridge.bind(pi); };
let owner: Parameters<typeof bridge.bind>[0] | undefined;
/** Where each item goes: Phi's config knobs `ui.aboveInput` and `ui.footer`, when Phi is there and they name each item at most once. */
function place(): Record<PlaceItem, Slot> {
	const ui = owner && (hostServices(owner).readConfig?.().knobs as { ui?: { aboveInput?: string[]; footer?: string[] } } | undefined)?.ui;
	const above = ui?.aboveInput ?? [], footer = ui?.footer ?? [], all = [...above, ...footer];
	if (new Set(all).size !== all.length || !all.every(x => x in DEFAULT_PLACE)) return DEFAULT_PLACE;
	return { ...DEFAULT_PLACE, ...Object.fromEntries(above.map(x => [x, "aboveInput"])), ...Object.fromEntries(footer.map(x => [x, "footer"])) };
}

/** The status row as Phi's page draws it. A wait spins there; jobs are still text. While Pi works only a wait stays. */
export function statusPart(text: string | undefined, working = false): StatusPart | undefined {
	if (!text) return undefined;
	const kind = /^Waiting on /.test(text) ? "wait" : /background job|next check/.test(text) ? "jobs" : "other";
	return working && kind !== "wait" ? undefined : { text, kind, spin: kind === "wait" };
}
// The session plugin's wait words ("Waiting on tools and research"; plugins/session SESSION_STATUS). A literal, not an
// import: footer loads without the session plugin.
const SESSION_STATUS = "phi-sessions";

// brook 11-11: one check clock per session; its one time ("check 21:44") ends the row, no per-plugin times.
const noTime = (t: string | undefined, one: boolean) => one ? t?.replace(/,?\s*(?:next check|check|look) \d\d:\d\d/g, "").trim() : t;
const workText = (statuses: ReadonlyMap<string, string>) => noTime(statuses.get("phi-background"), statuses.has(CHECK_STATUS))?.replace(/\s*·\s*/g, ", ").replace(/(\d+) job(s?)\b/, "$1 background job$2").replace(/\blook (\d)/, "next check $1").trim() || "";

/** The items the placement table puts in one slot, in a fixed order (talk, waits, jobs, health), joined with commas. @public */
export function placed(statuses: ReadonlyMap<string, string>, slot: "aboveInput" | "footer"): string | undefined {
	const host = bridge.get(), P = place(), talkText = () => host.talkText?.() ?? "", talkQueueText = () => host.talkQueueText?.() ?? "", text: Record<string, string> = { talk: talkText() || "", waits: statuses.get(SESSION_STATUS) || "", jobs: workText(statuses), health: statuses.get("phi-health") || "" };
	const parts = (["talk", "waits", "jobs", "health"] as const).filter(k => P[k] === slot).map(k => text[k]).filter(Boolean);
	// brook 12-19: the check time shows whenever the clock has one (any open source: jobs, subagents or sessions alone).
	if (P.jobs === slot && statuses.get(CHECK_STATUS)) parts.push(statuses.get(CHECK_STATUS)!);
	// brook 11-11: talk mode's queue count, last on the row above the input, only when N>0.
	// (the chat plugin also sets the phi-talk-queue status, only so the row repaints when the count changes)
	if (slot === "aboveInput" && talkQueueText()) parts.push(talkQueueText());
	return parts.length ? parts.join(", ") : undefined;
}

/** The status row's text: session waits, jobs, the check time; middle dots become commas. Undefined when nothing temporary runs. */
export function statusRowText(statuses: ReadonlyMap<string, string>): string | undefined {
	return placed(statuses, "aboveInput");
}

/** Footer line 2 notices: the footer slot (talk, health). Talk's "queue N" stays above the input. */
export function footerNotices(statuses: ReadonlyMap<string, string>): string | undefined {
	const parts = [placed(statuses, "footer")].filter(Boolean);
	return parts.length ? parts.join(", ") : undefined;
}
