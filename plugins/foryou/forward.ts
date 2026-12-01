/**
 * The new flow: a cheap filter, then 4u.
 * The daemon fetches new messages; one cheap model call per batch only says pass or drop (with a reason).
 * What passes goes to the 4u session as one chat message; 4u decides, makes cards, hands work out, tracks.
 */
import { defaultMeAliases, isMe, type Msg, type Source } from "./proactive.ts";
import { personForSource, personText } from "./people.ts";

export interface FilterVerdict { pass: boolean; why: string; ids: string[]; urgent?: boolean; who?: string; gist?: string }

/** The cheap model's only question: does any of this involve brook? */
/**
 * Senders/subjects that always reach 4u, whatever the cheap model thinks: his advisor and lab, his school's
 * offices, and his reviewer/PC duties. brook missed a PacificVis reviewer discussion and an advisor funding notice
 * because the filter read "not addressed to him by name" as noise. Extra patterns: config "passList" (regex strings).
 */
const DEFAULT_PASS = ["advisor", "school\\.edu\\.cn", "某大学", "PacificVis", "\\bPCS\\b", "precisionconference", "\\[submission \\d+\\]", "reviewer", "审稿", "研究生院|yjsy", "财务|cwc@", "基金|funding", "invitation to chair|invit(e|ation) to (review|serve|speak)"];
/** Words that are everywhere in chats (class groups, signups): they force mail through, but in a chat the filter model decides. */
const MAIL_ONLY_PASS = ["deadline|\\bddl\\b|截止|前反馈|@所有人|@all\\b"];
/**
 * Mail and messages that always pass, before the model. Never brook's own message: his WeChat name contains
 * 某大学, so his own "哇塞" in a friends' group was forced through (11-03).
 */
export function mustPass(m: Msg, extra: string[] = [], o: { me?: string; mail?: boolean } = {}): boolean {
	if (o.me && isMe(m.sender, o.me, defaultMeAliases)) return false;
	const hay = [m.sender, m.text.split("\n")[0].replace(/^Subject: /, "")];
	return [...DEFAULT_PASS, ...(o.mail === false ? [] : MAIL_ONLY_PASS), ...extra].some(p => { try { const re = new RegExp(p, "i"); return hay.some(h => re.test(h)); } catch { return false; } });
}
/** What a forced row shows: who and what they said, like the model's rows. The reason ("pass list") stays internal. */
export function forcedRow(forced: Msg[]): { who: string; gist: string } {
	const m = forced.at(-1)!;
	return { who: m.sender.slice(0, 30), gist: m.text.replace(/^Subject: /, "").replace(/\s+/g, " ").trim().slice(0, 80) };
}

/** His own new messages in a chat that still has open items: they may close them, so they skip the cheap filter. */
export function mineClosing(fresh: Msg[], me: string, openHere: number): Msg[] {
	return openHere > 0 ? fresh.filter(m => isMe(m.sender, me, defaultMeAliases)) : [];
}

export function filterPrompt(o: { me: string; source: Source; context: Msg[]; fresh: Msg[]; memory: string; lines: string; /** This chat's own person; when not given and `dir` is, read from the people table (id first, then name). */ person?: string; /** The 4u data dir whose people table to read. */ dir?: string; /** brook's recent "should have passed" / "noise" marks from the feed log (brook 11-15). */ feedback?: string }): string {
	const fmt = (m: Msg) => `[${m.id}] ${m.time} ${m.sender}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`;
	const own = o.person === undefined && o.dir !== undefined ? personForSource(o.source, o.dir) : undefined, person = o.person ?? (own && personText(own));
	return `You filter messages for ${o.me}'s assistant. Pass a batch only if at least one new message needs or changes something for ${o.me}:
asks or @mentions him, replies to him, waits on him, delivers something he asked for, sets a deadline or decision in his projects,
or moves one of his lines of work (below). Drop chit-chat, FYI that changes nothing, and questions clearly addressed to someone else
(an @mention of another person makes that question theirs). When unsure, pass: the assistant decides.
Mail is rarely addressed to him by name; that is not noise. Always pass: reviewer/PC duties (review discussions, assignments,
"[submission N]" threads, chair or review invitations), his advisor and lab, his school's offices (finance, graduate school, funding
calls), deadlines, and invitations that need prep or a reply. Drop newsletters, receipts, login alerts, marketing, and automatic
"received your submission" confirmations.

${person ? `This chat is with (what ${o.me} wrote down about this person; follow it. "never a work card" / "handles them himself" = drop, unless urgent as defined below):\n${person.slice(0, 1500)}\n\n` : ""}About ${o.me} and the people here: ${o.memory.slice(0, 4000) || "(no memory)"}
His lines of work:
${o.lines || "(none)"}
${o.feedback ? `\nbrook corrected these earlier calls; lean the same way on similar messages:\n${o.feedback}\n` : ""}
Source: ${o.source.name}${o.source.chat ? ` (${o.source.chat} chat)` : ""}
Earlier messages (context only):
${o.context.map(fmt).join("\n") || "(none)"}
New messages:
${o.fresh.map(fmt).join("\n")}

Reply with JSON only: {"pass": true|false, "why": "<one short line>", "ids": ["<ids of the new messages that matter>"], "urgent": true|false, "who": "<short name of the person asking, when pass>", "gist": "<when pass: 3-8 plain English words, what they want, e.g. \"asks for the October CSV\">"}
urgent = due today, or someone is blocked on ${o.me} right now. Almost always false.
Who waits on whom: read the last open question and its answer. If ${o.me} asked and the other person answered "I'll tell you later",
nothing waits on ${o.me} (drop it unless something else does). Write "who" as their name; in "why" and "gist" use the name, never "he"/"she".`;
}

export function parseFilter(raw: string): FilterVerdict | undefined {
	const m = raw.match(/\{[\s\S]*\}/);
	if (!m) return undefined;
	try {
		const v = JSON.parse(m[0]);
		if (typeof v.pass !== "boolean") return undefined;
		return { pass: v.pass, why: String(v.why ?? "").slice(0, 200), ids: Array.isArray(v.ids) ? v.ids.map(String).slice(0, 40) : [], ...(v.urgent === true && v.pass ? { urgent: true } : {}), ...(v.pass && typeof v.who === "string" && v.who.trim() ? { who: v.who.trim().slice(0, 30) } : {}), ...(v.pass && typeof v.gist === "string" && v.gist.trim() ? { gist: v.gist.replace(/\s+/g, " ").trim().slice(0, 80) } : {}) };
	} catch { return undefined; }
}

interface Forward { source: Source; sourceKey: string; fresh: Msg[]; context: Msg[]; why: string; ids: string[]; howToRead: string; urgent?: boolean; who?: string; gist?: string; /** Passed only because brook replied here (may close a loop); not an ask. */ own?: boolean }


