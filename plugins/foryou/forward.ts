/**
 * The new flow: a cheap filter, then 4u.
 * The daemon fetches new messages; one cheap model call per batch only says pass or drop (with a reason).
 * What passes goes to the 4u session as one chat message; 4u decides, makes cards, hands work out, tracks.
 */
import { defaultMeAliases, isMe, type Msg, type Source } from "./proactive.ts";

export interface FilterVerdict { pass: boolean; why: string; ids: string[]; urgent?: boolean; who?: string; gist?: string }

/** The cheap model's only question: does any of this involve brook? */
/**
 * Senders/subjects that always reach 4u, whatever the cheap model thinks: his advisor and lab, his school's
 * offices, and his reviewer/PC duties. brook missed a PacificVis reviewer discussion and an advisor funding notice
 * because the filter read "not addressed to him by name" as noise. Extra patterns: config "passList" (regex strings).
 */
export const DEFAULT_PASS = ["advisor", "school\\.edu\\.cn", "某大学", "PacificVis", "\\bPCS\\b", "precisionconference", "\\[submission \\d+\\]", "reviewer", "审稿", "研究生院|yjsy", "财务|cwc@", "基金|funding", "invitation to chair|invit(e|ation) to (review|serve|speak)"];
/** Words that are everywhere in chats (class groups, signups): they force mail through, but in a chat the filter model decides. */
export const MAIL_ONLY_PASS = ["deadline|\\bddl\\b|截止|前反馈|@所有人|@all\\b"];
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

export function filterPrompt(o: { me: string; source: Source; context: Msg[]; fresh: Msg[]; memory: string; lines: string; /** people.md card(s) of this chat's own person, matched by id. */ person?: string; /** brook's recent "should have passed" / "noise" marks from the feed log (brook 11-15). */ feedback?: string }): string {
	const fmt = (m: Msg) => `[${m.id}] ${m.time} ${m.sender}: ${m.text.replace(/\s+/g, " ").slice(0, 600)}`;
	return `You filter messages for ${o.me}'s assistant. Pass a batch only if at least one new message needs or changes something for ${o.me}:
asks or @mentions him, replies to him, waits on him, delivers something he asked for, sets a deadline or decision in his projects,
or moves one of his lines of work (below). Drop chit-chat, FYI that changes nothing, and questions clearly addressed to someone else
(an @mention of another person makes that question theirs). When unsure, pass: the assistant decides.
Mail is rarely addressed to him by name; that is not noise. Always pass: reviewer/PC duties (review discussions, assignments,
"[submission N]" threads, chair or review invitations), his advisor and lab, his school's offices (finance, graduate school, funding
calls), deadlines, and invitations that need prep or a reply. Drop newsletters, receipts, login alerts, marketing, and automatic
"received your submission" confirmations.

${o.person ? `This chat is with (what ${o.me} wrote down about this person; follow it. "never a work card" / "handles them himself" = drop, unless urgent as defined below):\n${o.person.slice(0, 1500)}\n\n` : ""}About ${o.me} and the people here: ${o.memory.slice(0, 4000) || "(no memory)"}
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

export interface Forward { source: Source; sourceKey: string; fresh: Msg[]; context: Msg[]; why: string; ids: string[]; howToRead: string; urgent?: boolean; who?: string; gist?: string; /** Passed only because brook replied here (may close a loop); not an ask. */ own?: boolean }

/** One chat message to 4u for everything that passed this round. */
export function forwardPrompt(batches: Forward[], now = new Date(), me = ""): string {
	const fmt = (m: Msg, hot: Set<string>) => `${hot.has(m.id) ? "▸ " : "  "}[${m.id}] ${m.time} ${m.sender}${isMe(m.sender, me, defaultMeAliases) ? " (me = brook)" : ""}: ${m.text.replace(/\s+/g, " ").slice(0, 1200)}`;
	const parts = batches.map(b => {
		const hot = new Set(b.ids);
		return `### ${b.source.name} (source key ${b.sourceKey})${b.source.project ? `, project ${b.source.project}` : ""}
Filter: ${b.why}
${b.context.length ? `Before:\n${b.context.slice(-6).map(m => fmt(m, hot)).join("\n")}\n` : ""}New:
${b.fresh.map(m => fmt(m, hot)).join("\n")}
Read more: ${b.howToRead}`;
	});
	return `[4u: new messages, ${now.toISOString().slice(0, 16).replace("T", " ")}] ▸ marks what the filter thinks matters.

${parts.join("\n\n")}

Decide with everything you know (memory, lines, open loops, the session board):
- Already tracked or already done? Update that loop/line (loops tool "note", "done") instead of a new card.
- A message from brook himself that answers, delivers or settles an open item means he handled it: close it (loops tool "done")
  with a one-line note such as "you replied in WeChat 10:45". If unsure it covers the item, note it and leave it open.
- Someone else's question, or nothing for brook? Leave it.
- Needs brook? Create one card per piece of work (loops tool "create", with line, refs, and choices). Prepare first when
  it is cheap and read-only (read the thread, check the owner session or project), so the card brings facts or a draft.
- Work for a session? Hand it over with the chat tool (handoff to the line's owner); its reply comes back to you.
- Someone asks brook (an @mention of him, a DM to him, a direct question): do not stop at a card. Route a reply task
  (chat handoff to the line's owner, or the session that knows the answer; 4u itself when none fits) with: the
  chat, the exact message, what to answer. A routine answer in that existing chat and task goes out under brook's
  message rules (exact signature line, exact recipient, read it back, no blind retry). Only money, credentials, a new
  recipient, sensitive personal claims, new commitments, or anything destructive or exposing wait for him on the card.
Then reply to brook in ONE short message: what came in and what you did, e.g. "3 new: 1 needs you (card), 2 noted".
If nothing needs him, reply only "No change." (it is hidden from him).`;
}

/**
 * The hourly review: 4u wakes by itself and brings every card up to date with what changed since
 * (brook did it, a session moved on, a date passed). Silent unless something needs him.
 */
export function reviewPrompt(o: { board?: string; open: { id: string; title: string; status: string; at: string; due?: string; session?: string }[]; since?: string; now?: Date }): string {
	const now = o.now ?? new Date();
	const list = o.open.map(i => `- id=${i.id} [${i.status}${i.due ? `, due ${i.due}` : ""}${i.session ? `, ${i.session}` : ""}] ${i.title}`).join("\n");
	return `[4u: hourly review, ${now.toISOString().slice(0, 16).replace("T", " ")}${o.since ? `; last review ${o.since.slice(0, 16).replace("T", " ")}` : ""}]

Bring brook's cards up to date. For each open card below, check what changed since it was made:
- the activity log (what sessions did), the owner session's latest state, the session board, and the source thread if cheap;
- brook may have done it himself (a reply already sent, a file already submitted): then close it (loops "done") with a one-line note;
- the task changed (new ask, new date, someone else took it): update it (loops "note", "next", "choices", or "remind");
- a passed date or a stale wait: "remind" at a new time, or ask him once.
Also update lines of work and memory if you learn something lasting.
Do not start work and do not send anything. When nothing changed, reply only "No change." (brook is not told).
Otherwise reply with one short line per changed card.

Open cards:
${list || "(none)"}${o.board ? `

Where each session stands now:
${o.board}` : ""}`;
}

/** Work/school WeChat chats (Mango, lab): not "personal" even though they come through WeChat. */
export const WORK_WECHAT = new Set(["yyh951102", "10000000007@chatroom", "10000000005@chatroom", "zwh277092075"]);
/**
 * Friends' WeChat (not work, school or money): while brook is chatting with 4u it must not land in that chat.
 * Its card is made quietly; only urgent ones (due today, someone blocked on him now) get one line.
 */
export function personalQuiet(f: Forward): boolean {
	if (f.own || f.source.always || f.source.project || !/^wechat/.test(f.source.kind)) return false;
	const id = f.sourceKey.replace(/^wechat[^:]*:/, "");
	return !WORK_WECHAT.has(id) && !/(工作|实验室|lab|学校|课题|mango|kestrel|报销|付款|转账)/i.test(f.source.name);
}
/** The one line an urgent personal message gets mid-thread, instead of the full batch. */
export const quietLine = (f: Forward) => `[4u: one line] ${f.who || f.source.name}: ${(f.gist || f.why).replace(/\s+/g, " ").slice(0, 160)} (card in 4u; source key ${f.sourceKey})`;

/**
 * brook is mid-thread with 4u (10-min rule, or a turn in progress): nothing goes into the chat. Every ask
 * becomes a strip row (urgent ones marked: due today or someone blocked on him now); the whole batch, his own
 * replies included, is held and goes to 4u once he is quiet. Not active: everything goes now.
 */
export function midThreadPlan(forwards: Forward[], active: boolean, stripOnly: (f: Forward) => boolean = () => false): { send: Forward[]; hold: Forward[]; strip: { f: Forward; urgent: boolean }[] } {
	if (!active) return { send: forwards, hold: [], strip: [] };
	return { send: [], hold: forwards.filter(f => !stripOnly(f)), strip: forwards.filter(f => !f.own).map(f => ({ f, urgent: !!f.urgent })) };
}

/** brook 11-09: the one nightly message. 4u works through the whole pile (held batches + open cards) and leaves a morning summary. */
export function nightPrompt(o: { held: string; review: string }): string {
	return `[4u: nightly pile run]

brook is asleep. Work through everything that piled up today, item by item: prepare the next step (a draft, a file, a plan) or handle it
yourself where the loop's autonomy level allows (routine replies with the signature; never money, credentials, new recipients, new commitments,
or anything destructive). Do not ask brook anything now.
When done, end with a short "Morning summary" for brook: what you handled, what is prepared for him to send or decide, what is still open.
${o.held ? `\n## Held today\n${o.held}\n` : ""}
## Open cards
${o.review}`;
}
