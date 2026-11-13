/**
 * Sessions coordinate with each other directly, so brook only hears about real decisions.
 *
 * Tool `chat` (brook 11-10: "one conversation per pair of sessions, like a WeChat chat. If the last message is mine,
 * I'm waiting, so checks run."): send, close (stop waiting on a peer), board (live sessions and what they do).
 * Waiting is computed: I wait on a peer exactly when the last message between us is mine and I have not closed it.
 */
import { quietly } from "../core/stale.ts";
import { toolSummary } from "../core/tool-summary.ts";
import { singleInterval } from "../core/single-timer.ts";
import { statusOnce } from "../core/status-once.ts";
import { injector } from "../core/inject.ts";
import { sharedClock } from "../core/check-clock.ts";
import { QUESTION_OPEN, QUESTION_CLOSE } from "../core/question-events.ts";
import { onTalkChange, setTalk, talkSend, talkText, TALK_STATUS , loadTalk, TALK_QUEUE_MSG, TALK_QUEUE_STATUS, talkQueueText, talkQueueList, talkQueueRead } from "../core/talk.ts";
import { renderInjection } from "../core/inject.ts";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { board, chatRoot, claimName, nameBase, nameFree, retireName, slug, find, send, join_, type Note, type Peer } from "./chat.ts";
import { CHAT_WAITING } from "../core/chat-waiting.ts";
import { BACKGROUND_CHANGED, BACKGROUND_STATE_QUERY, backgroundState, type BackgroundState } from "../core/background-state.ts";
import { clock } from "./check-schedule.ts";
import { coverChecks, nextChatCheck, inboxHeard, closeWaits, setCheck, loadWaiting, NO_CHECK, receivedNote, sameWaiting, saveWaiting, sentNote, stoppedText, tick, waitingLines, waitingPath, waitingText, type Waiting } from "./waiting.ts";

const WAIT_STATUS = "pix-chat";
/** Every chat message to a live session arrives like a user steer (brook 11-09: "only steer is needed, that is much
 *  more simple"): busy, at its next step mid-job; idle, it starts a turn. */
export const DELIVERY = { triggerTurn: true, deliverAs: "steer" as const };
const WAITS_STATUS = "pix-chat-waits";  // the footer shows this on its own line
const STOPPED_STATUS = "pix-chat-stopped";  // "pix stopped without replying": the status row, never "Waiting on"
const TICK_MS = 30_000;

const MSG = "pix-chat";
const MSG_CHECK = "pix-chat-check";
/** Sessions that never join chat. (4u joins: it hands work out and gets replies back here.) */
const OFF = new Set<string>();

/** brook 11-10: the delivered text is the sender, the message and one short line. No thread ids. */
export function format(n: Pick<Note, "from" | "text">): string {
  return `[chat from "${n.from}"]\n\n${n.text}\n\n${replyLine(n.from)}`;
}
export const FYI_LINE = "For brook, not for you to answer: tell him in plain words if it helps; he answers in that session or on the phone.";
export const replyLine = (from: string) => `Answer with chat send to="${from}" if needed; no reply needed when nothing is open.`;

export default function (pi: ExtensionAPI) {
  let me: Peer | undefined;
  let room: ReturnType<typeof join_> | undefined;
  let sent: (Note & { to: string }) | undefined;  // last message sent, rendered as a bubble in this pane

  // Who I wait on (asks/handoffs without a reply), shown quietly in the footer and kept across /reload.
  let ui: { setStatus?: (key: string, text?: string) => void } | undefined;
  const statusSet = statusOnce();
  let timer: ReturnType<typeof setInterval> | undefined, shown: string | undefined;
  const waitFile = () => me && waitingPath(chatRoot(), me.name);
  const setWaiting = (next: (w: Waiting) => Waiting) => {
    const f = waitFile(); if (!f) return;
    const old = loadWaiting(f), w = next(old);
    if (!sameWaiting(old, w)) saveWaiting(f, w);
    const text = waitingText(w);
    // brook 11-04: no "No reply from X" / "X left" in the footer; the waiting session gets a wake-up instead (tick).
    statusSet.set(ui, WAIT_STATUS, undefined);
    statusSet.set(ui, WAITS_STATUS, waitingLines(w));
    statusSet.set(ui, STOPPED_STATUS, stoppedText(w));
    if (text !== shown) { shown = text; pi.events?.emit?.(CHAT_WAITING, { text }); }
    clockSource();
  };
  // brook 11-11: quiet checks on chat waits run on the session's one check clock (core/check-clock.ts), shared with
  // jobs and subagents; this plugin's own tick only catches events (the peer left or stopped without replying).
  const checks = sharedClock(pi);
  const clockSource = () => { const f = waitFile(); if (!f) return; checks.source("chat", {
    next: () => nextChatCheck(loadWaiting(f)),
    cover: (t) => { let lines: string[] = []; setWaiting0(w => { const r = coverChecks(w, t, new Map(board().map(x => [x.name, x.status ?? ""]))); lines = r.lines; return r.w; }); return lines; },
  }); };
  const setWaiting0 = (next: (w: Waiting) => Waiting) => { const f = waitFile(); if (!f) return; const old = loadWaiting(f), w = next(old); if (!sameWaiting(old, w)) saveWaiting(f, w); statusSet.set(ui, WAITS_STATUS, waitingLines(w)); };
  // A reply I wait for is background work another session does: it counts like a running job (goal, phone),
  // and its health check is a next check time like a job's. It is not a local process, so autoreload ignores it.
  pi.events?.on?.(BACKGROUND_STATE_QUERY, (data: unknown) => {
    const f = waitFile(); if (!f || !data || typeof data !== "object") return;
    const w = loadWaiting(f).waits.filter(x => !x.stopped), q = data as BackgroundState;
    q.waits = (q.waits ?? 0) + w.length;
    for (const x of w) if (x.check && x.check.next < NO_CHECK && (q.nextLook === undefined || x.check.next < q.nextLook)) q.nextLook = x.check.next;
  });
  // While this session works, due checks wait: a follow-up queued mid-turn arrives after the turn, often after the
  // reply already closed the wait, and several pile up (brook 11-04: four stale "no reply for N min" in a row).
  let working = false;
  const injectCheck = injector(pi, MSG_CHECK, (m, o) => talkSend(pi.sendMessage.bind(pi), m, o));
  const check = () => {
    if (working) return;
    if (ui && me) (ui as { setTitle?: (t: string) => void }).setTitle?.(me.name);
    let wakes: string[] = [];
    setWaiting(w => { const r = tick(w, new Map(board().map(x => [x.name, x.status ?? ""])), Date.now(), me ? inboxHeard(chatRoot(), me.name) : undefined, { checks: false }); wakes = r.wakes; return { waits: r.waits, notices: r.notices }; });
    for (const text of wakes) injectCheck({ kind: "chat wake", summary: text.replace(/\s+/g, " ").split(". ")[0].slice(0, 160), text, details: { text } }, { triggerTurn: true, deliverAs: "followUp" });
  };

  const receive = (n: Note) => {
    // brook 11-13 ~21:10: "questions silent after i sent message. that is bad. dude, see how other's chat message goes
    // to you": a session's question to brook reaches 4u like any chat message (at once, visible, wakes 4u, held by
    // talk). It is not a reply to 4u (4u's waits stay) and carries no way to answer: 4u explains, brook answers.
    if (n.fyi) return talkSend(pi.sendMessage.bind(pi), { customType: MSG, display: true, details: n, content: `[chat from "${n.from}"]\n\n${n.text}\n\n${FYI_LINE}` }, DELIVERY);
    setWaiting(w => receivedNote(w, n));  // the last message is theirs: I no longer wait on them
    talkSend(pi.sendMessage.bind(pi), { customType: MSG, display: true, details: n, content: format(n) }, DELIVERY);
  };

  // brook 11-13: "their question also should deliver to this 4u session": every question a session asks brook (the
  // question tool, Save / Don't save) is told to 4u, and again when it is answered or cancelled, so 4u holds no stale
  // one. Read-only: 4u gets no way to answer. Not 4u's own, not a helper's (it has no brook to ask).
  const asked = new Map<string, string>();
  const tell4u = (text: string) => { if (!me || me.name === "4u" || process.env.PI_SUBAGENT_CHILD || !board().some(p => p.name === "4u")) return false; try { send(me.name, "4u", text, undefined, true /* fyi */); return true; } catch { return false; } };
  pi.events.on(QUESTION_OPEN, (d: any) => {
    if (!d?.id || asked.has(String(d.id))) return;
    const qs: any[] = Array.isArray(d.questions) && d.questions.length ? d.questions : [d];
    const body = qs.map(q => [`Question: ${String(q.question ?? "").slice(0, 1000)}`, q.context ? String(q.context).slice(0, 1500) : "", ...(Array.isArray(q.options) ? q.options : []).slice(0, 12).map((o: any) => `- ${String(o?.label ?? "").slice(0, 200)}${o?.description ? `: ${String(o.description).slice(0, 300)}` : ""}`)].filter(Boolean).join("\n")).join("\n\n");
    const short = String(qs[0].question ?? "").replace(/\s+/g, " ").slice(0, 120);
    if (tell4u(`${me!.name} asks brook (open; he answers there or on the phone):\n${body}`)) asked.set(String(d.id), short);
  });
  pi.events.on(QUESTION_CLOSE, (d: any) => {
    const short = asked.get(String(d?.id)); if (short === undefined) return;
    asked.delete(String(d.id));
    const a = typeof d.answer === "string" && d.answer.trim() ? d.answer.trim().slice(0, 600) : "";
    tell4u(a ? `${me!.name}'s question is answered ("${short}"): ${a}` : `${me!.name}'s question was cancelled ("${short}").`);
  });

  // /talk (brook 11-08): hold job reports and session replies while brook talks here; /talk again lets them in.
  let talkUi: { setStatus(k: string, v: string | undefined): void } | undefined;
  const talkStatus = () => { talkUi?.setStatus?.(TALK_STATUS, talkText() || undefined); talkUi?.setStatus?.(TALK_QUEUE_STATUS, talkQueueText() || undefined); };
  onTalkChange(talkStatus);
  // brook 11-11: the batch delivered when talk ends is one injection row; talk_queue lets the agent peek meanwhile.
  pi.registerMessageRenderer?.(TALK_QUEUE_MSG, renderInjection as never);
  pi.registerTool({
    name: "talk_queue",
    label: "Talk queue",
    description: "While talk mode is on, chat messages, subagent notices and 4u batches wait in a queue (delivered as one batch when talk ends). " +
      "list: the queued items (id, kind, one line). read id=…: the full text of one item; it stays queued.",
    parameters: Type.Object({ action: StringEnum(["list", "read"]), id: Type.Optional(Type.String()) }),
    async execute(_id, p) {
      const out = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: {} });
      if (p.action === "read") { const t = p.id ? talkQueueRead(p.id) : undefined; return out(t ?? `no queued item ${p.id ?? ""}`.trim()); }
      const l = talkQueueList();
      return out(l.length ? l.map(x => `${x.id} ${x.kind}: ${x.summary}`).join("\n") : "the talk queue is empty");
    },
  });
  pi.registerCommand?.("talk", {
    description: "Talk without interruptions: job reports and session replies wait until /talk again",
    handler: async (_args, ctx) => {
      talkUi = ctx.ui;
      const r = setTalk();
      ctx.ui.notify(r.on ? "Talk on: reports and replies wait. /talk again lets them in." : `Talk off${r.delivered ? `: ${r.delivered} waiting message${r.delivered > 1 ? "s" : ""} delivered` : ""}`, "info");
    },
  });
  pi.on("session_start", (_e, ctx) => {
    room?.close(); room = undefined; me = undefined;
    talkUi = ctx.ui;
    { const sid = ctx.sessionManager?.getSessionId?.(); if (sid) loadTalk(sid, pi.sendMessage.bind(pi) as never); }
    talkStatus();
    // Names are the folder name only (kaji, mango-2), never a task title or a "π - " prefix.
    const base = nameBase(ctx.cwd, ctx.sessionManager?.getSessionId?.());
    if (OFF.has(slug(base)) || process.env.PIX_CHAT_OFF) return;  // brook's personal session stays out of project chat
    const name = claimName(base, process.pid, undefined, ctx.sessionManager?.getSessionId?.());
    // Keep Pi's own session name (Remote list, /resume) in step; the id and routing stay the same.
    const named = pi.getSessionName();
    if (named && named !== name) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(name);
    const fam = new RegExp(`^${slug(base).replace(/[.]/g, "\\.")}(-\\d+)?$`);
    me = { name, cwd: ctx.cwd, pid: process.pid, session: ctx.sessionManager?.getSessionId?.(), at: Date.now(), status: "idle", doing: "", ...(fam.test(name) ? {} : { chosen: true }) };
    // The coordinator was "for-you" until 11-08: that name now forwards to "4u".
    if (name === "4u") retireName("for-you", "4u", me.session);
    room = join_(me, receive);
    ui = ctx.hasUI ? ctx.ui : undefined;
    statusSet.forget();
    title(ctx);
    check();
    clearInterval(timer); timer = singleInterval("chat-waits", check, TICK_MS);
  });
  // The terminal tab/pane title is the board name ("mango-2"), so Otty tabs match the board.
  // Pi rewrites the title on session_info_changed and some redraws; re-apply ours after it.
  const title = (ctx: ExtensionContext) => { if (me && ctx.hasUI) (ctx.ui as { setTitle?: (t: string) => void }).setTitle?.(me.name); };
  // A name set with /name (or chat set name=) becomes this session's board name: news-infra instead of mango-1.
  // Same session id, same history; the old name forwards so mail still arrives.
  const rename = (wanted: string): string => {
    if (!me || !room) return "chat is not ready";
    const name = slug(wanted);
    if (name === me.name) return `Already "${name}".`;
    if (name === "for-you" || name === "4u" || !nameFree(name, me.session)) return `"${name}" is taken by another live session.`;
    const old = me.name;
    room = (room as any).rename(name);
    me = { ...me, name, chosen: true };
    return `Renamed "${old}" to "${name}". Messages to "${old}" still reach you.`;
  };
  pi.on("session_info_changed" as any, (e: { name?: string }, ctx: ExtensionContext) => {
    if (e?.name && me && slug(e.name) !== me.name && me.session !== "pix-foryou") {
      const r = rename(e.name);
      if (!r.startsWith("Renamed") && ctx.hasUI && !r.startsWith("Already")) ctx.ui.notify(r, "warning");
    }
    setTimeout(quietly(() => title(ctx)), 0);
  });
  // brook 11-09: running background jobs or subagents keep the board status busy after the turn ends, so a waiter
  // does not see "stopped without replying" while this session still works for it.
  const subs = new Set<string>();
  const bgBusy = () => subs.size > 0 || backgroundState(pi).running > 0;
  const publish = () => { const s = working || bgBusy() ? "busy" : "idle"; if (room && board().find(x => x.name === me?.name)?.status !== s) room.update({ status: s }); };
  pi.events?.on?.(BACKGROUND_CHANGED, () => publish());
  pi.events?.on?.("subagent:async-started", (d: unknown) => { const r = d as { id?: unknown; sessionId?: unknown } | undefined; if (typeof r?.id === "string" && r.sessionId === me?.session) { subs.add(r.id); publish(); } });
  pi.events?.on?.("subagent:async-complete", (d: unknown) => { const r = d as { id?: unknown } | undefined; if (typeof r?.id === "string" && subs.delete(r.id)) publish(); });
  pi.on("agent_start", (_e, ctx) => { working = true; checks.hold(true); room?.update({ status: "busy" }); title(ctx); });
  pi.on("agent_end", () => { working = false; publish(); check(); checks.hold(false); });
  pi.on("session_shutdown", () => { checks.drop("chat"); clearInterval(timer); timer = undefined; room?.close(); room = undefined; });

  pi.registerMessageRenderer(MSG, (message, { expanded }, theme) => {
    const n = message.details as Note;
    // brook 11-05: a card like a tool call (Pi's box): the sender on top, the message as markdown below (all of it,
    // as Pi shows it), and the reply line only when expanded (ctrl+o).
    const box = new Box(1, 1, (t: string) => theme.bg("customMessageBg", t));
    box.addChild(new Text(theme.bold(n.from), 0, 0));
    box.addChild(new Markdown(n.text.trim(), 0, 0, getMarkdownTheme()));
    if (expanded) box.addChild(new Text(theme.fg("dim", replyLine(n.from)), 0, 0));
    return box;
  });


  const show = (ps: Peer[]) => ps.map((p) =>
    `${p.name === me?.name ? "* " : "  "}${p.name}${p.session ? ` (${p.session})` : ""} [${p.status}] ${p.cwd}\n    doing: ${p.doing || "-"}`).join("\n");

  pi.registerTool({
    name: "chat",
    label: "Chat",
    description: "Chat with other Pi sessions on this Mac, instead of asking brook to relay. One conversation per pair of sessions. " +
      "send: a message to=session; it reaches them (wakes them if idle). " +
      "While the last message in a conversation is yours, you are waiting: checks after 30 min, then 60 min, then you pick (close, send again, or check checkMinutes=N); one shared check wakes you for all open waits (chats, jobs, subagents) at the earliest time any asked for. Any message from them ends the wait; you are also woken if they exit or stop without replying. " +
      "close: stop waiting on to=session (or to=\"all\"). " +
      "board: the live sessions and what each is doing; doing=… publishes your own line, name=… renames this session.",
    parameters: Type.Object({
      action: StringEnum(["send", "close", "board", "check", "set"]),
      to: Type.Optional(Type.String({ description: "Session name (unique prefix works)" })),
      message: Type.Optional(Type.String()),
      doing: Type.Optional(Type.String({ description: "board: one line on what this session is doing" })),
      name: Type.Optional(Type.String({ description: "board: give this session a task name (news-infra); the old name keeps forwarding" })),
      checkMinutes: Type.Optional(Type.Number({ minimum: 1, maximum: 1440, description: "check: the next check on to=session in this many minutes" })),
    }),
    renderCall(args, theme) {
      return new Text(theme.fg("muted", `chat ${toolSummary("chat", args).detail}`), 0, 0);
    },
    renderResult(r, _o, theme, context) {
      const n = (r.details as { sent?: Note & { to: string } } | undefined)?.sent;
      const t = r.content[0]?.type === "text" ? r.content[0].text : "";
      if (!n) return new Text(theme.fg(context.isError ? "error" : "muted", t), 0, 0);
      return new Text(`${theme.fg("accent", `to ${n.to}`)}\n${n.text}`, 0, 0);
    },
    async execute(_id, p, _signal, _update, _ctx: ExtensionContext) {
      const text = ((): string => {
        if (!me || !room) return "chat is not ready";
        const a = p.action === "set" ? "board" : p.action;
        if (a === "board") {
          const out: string[] = [];
          if (p.name) {
            const r = rename(p.name);
            if (r.startsWith("Renamed")) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(me!.name);
            out.push(r);
          }
          if (p.doing !== undefined) room!.update({ doing: p.doing });
          return [...out, `You are "${me!.name}".`, show(board())].join("\n");
        }
        if (a === "close") {
          const to = p.to ?? (p.thread === "all" ? "all" : undefined);
          if (!to) return "close needs to (a session, or \"all\")";
          const name = to === "all" ? "all" : (() => { const f = find(to, undefined, me!.name); return typeof f === "string" ? f : to; })();
          let closed: { to: string }[] = [];
          setWaiting(w => { const r = closeWaits(w, name); closed = r.closed; return r.w; });
          return closed.length ? `Stopped waiting on: ${closed.map(x => x.to).join(", ")}.` : "Not waiting on that session.";
        }
        if (a === "check") {
          if (!p.to || !(typeof p.checkMinutes === "number" && p.checkMinutes >= 1)) return "check needs to and checkMinutes (or chat close to stop waiting)";
          const f = find(p.to, undefined, me.name), name = typeof f === "string" ? f : p.to;
          let found = false;
          setWaiting(w => { const r = setCheck(w, name, p.checkMinutes!); found = r.found; return r.w; });
          return found ? `Next check on ${name} in ${p.checkMinutes} min.` : "Not waiting on that session.";
        }
        if (!p.to || !p.message) return "send needs to and message";
        const to = find(p.to, undefined, me.name);
        if (typeof to !== "string") return to.error;
        const n = send(me.name, to, p.message);
        sent = { ...n, to };
        const live = board().some((x) => x.name === to);
        // The last message is mine: I wait, and the clock (30, then 60 min) restarts.
        setWaiting(w => sentNote(w, { to, at: n.at, message: p.message }, live));
        const next = loadWaiting(waitFile()!).waits.find(x => x.to === to)?.check?.next;
        return `Sent to ${to}.` + (!live ? " It is not running now; the message waits until it comes back." : " Its answer will arrive as a message.") +
          (next && next < NO_CHECK ? ` Next check ${clock(next)} if no reply.` : "");
      })();
      const details = p.action === "send" && sent ? { sent } : {};
      sent = undefined;
      return { content: [{ type: "text", text }], details };
    },
  });
}
