// brook 2026-11-12 ("All 5", but no age-based expiry): source fixes for the 4u list.
//  1. date-bound items close once their explicit due date has passed (never by age)
//  2. brook's reply to the same person in another channel marks the item
//  3. items made by 4u/sessions (no person's message) go to a backlog, not brook's list
//  4. meeting notes: only meetings with a todo for brook go on, to the filter
//  5. WeChat groups muted unless opted in (config wechatWorkGroups); a chat that cannot be read is the health runner's (sources)
import type { Item, Msg, Source } from "./proactive.ts";
import { defaultMeAliases, isMe } from "./proactive.ts";
import { FORYOU_DEFAULTS } from "./defaults.ts";

/** 3. Made by 4u or a session, not from a person's message: no chat behind it and an internal source. */
const INTERNAL = /^(4u|for you|.*\bsession\b.*)$/i;
export function isBacklog(i: { source?: string; sourceKey?: string }): boolean {
	if (i.sourceKey) return false;  // A chat or a card with a source key.
	return INTERNAL.test(String(i.source ?? "").trim());
}

/** 4. Meetings with at least one open todo for brook (⭐ marks todos naming him, see meetingNoteText). */
export function meetingsForBrook(fresh: Msg[]): Msg[] {
	return fresh.filter(m => /- \[ \] ⭐/.test(m.text));
}

/** 5. A WeChat group not opted in by name or id (config wechatWorkGroups) is muted by default. */
export function wechatGroupMuted(src: Pick<Source, "kind" | "id" | "name" | "chat">, optIn: string[] = FORYOU_DEFAULTS.wechatWorkGroups): boolean {
	if (src.kind !== "wechat" || src.chat !== "group") return false;
	const name = String(src.name ?? "").replace(/^WeChat:\s*/, "");
	return !optIn.some(p => p && (src.id === p || name.toLowerCase().includes(p.toLowerCase())));
}

