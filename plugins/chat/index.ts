/**
 * Sessions coordinate with each other directly, so brook only hears about real decisions.
 *
 * Tool `chat` (brook 11-10: "one conversation per pair of sessions, like a WeChat chat. If the last message is mine,
 * I'm waiting, so checks run."): send, close (stop waiting on a peer), board (live sessions and what they do).
 * Waiting is computed: I wait on a peer exactly when the last message between us is mine and I have not closed it.
 */
import { registerMessageRenderer } from "../core/shown-renderers.ts";
import { quietly } from "../core/stale.ts";
import { nativeCallText } from "../core/tool-summary.ts";
import { singleInterval } from "../core/single-timer.ts";
import { statusOnce } from "../core/status-once.ts";
import { injector } from "../core/inject.ts";
import { sharedClock } from "../shared/check-clock.ts";
import { onTalkChange, setTalk, talkSend, talkText, TALK_STATUS , loadTalk, TALK_QUEUE_MSG, TALK_QUEUE_STATUS, talkQueueText, talkQueueList, talkQueueRead } from "../core/talk.ts";
import { renderInjection } from "../core/inject.ts";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFileSync } from "node:fs";
import { remoteDefaultPort, remoteTokenPath } from "../core/hub-paths.ts";
import { activeBoard, board, boardName, groupedBoard, chatRoot, claimName, fixedName, isLive, nameBase, nameFree, nameOfSession, nameProblem, slug, find, send, join_, type Note, type Peer } from "./chat.ts";
import { startAsleep, type AlertDeps } from "./alert.ts";
import { CHAT_WAITING } from "../core/chat-waiting.ts";
import { BACKGROUND_CHANGED, BACKGROUND_STATE_QUERY, backgroundState, type BackgroundState } from "../core/background-state.ts";
import { clock } from "../shared/tracker.ts";
import { coverChecks, openChatWaits, inboxHeard, closeWaits, loadWaiting, receivedNote, sameWaiting, saveWaiting, sentNote, stoppedText, tick, waitingLines, waitingPath, waitingText, type Waiting } from "./waiting.ts";

const WAIT_STATUS = "phi-chat";
/** Every chat message to a live session arrives like a user steer (brook 11-09: "only steer is needed, that is much
 *  more simple"): busy, at its next step mid-job; idle, it starts a turn. */
const DELIVERY = { triggerTurn: true, deliverAs: "steer" as const };
const WAITS_STATUS = "phi-chat-waits";  // the footer shows this on its own line
const STOPPED_STATUS = "phi-chat-stopped";  // "phi stopped without replying": the status row, never "Waiting on"
const TICK_MS = 30_000;  // safety net only: waits and busy all move on events first

const MSG = "phi-chat";
const MSG_CHECK = "phi-chat-check";
/** Sessions that never join chat. */
const OFF = new Set<string>();

/** brook 11-10: the delivered text is the sender, the message and one short line. No thread ids. */
export function format(n: Pick<Note, "from" | "text">): string {
  return `[chat from "${n.from}"]\n\n${n.text}\n\n${replyLine(n.from)}`;
}
// brook 12-15 (coordination review 2b): the message's kind (done/fyi vs ask) says whether a reply is wanted.
const replyLine = (from: string) => `(reply: chat send to="${from}")`;

/** Test seam: how wake:true starts a session (default: alert.ts launches Pi). */
export const wakeDeps: { launch?: AlertDeps["launch"] } = {};

export default function (pi: ExtensionAPI) {
  let me: Peer | undefined;
  let room: ReturnType<typeof join_> | undefined;
  let sent: (Note & { to: string }) | undefined;  // last message sent, rendered as a bubble in this pane

  // Who I wait on (asks/handoffs without a reply), shown quietly in the footer and kept across /reload.
  let ui: { setStatus?: (key: string, text?: string) => void; notify?: (text: string, kind?: string) => void; getEditorText?: () => string } | undefined;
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
  // brook 11-11: quiet checks on chat waits run on the session's one check clock (shared/check-clock.ts), shared with
  // jobs and subagents; this plugin's own tick only catches events (the peer left or stopped without replying).
  const checks = sharedClock(pi);
  const clockSource = () => { const f = waitFile(); if (!f) return; checks.source("chat", {
    open: () => openChatWaits(loadWaiting(f)),
    cover: (t) => coverChecks(loadWaiting(f), t, new Map(board().map(x => [x.name, x.status ?? ""]))),
  }); };
  // A reply I wait for is background work another session does: it counts like a running job (goal, phone),
  // and its health check is a next check time like a job's. It is not a local process, so autoreload ignores it.
  pi.events?.on?.(BACKGROUND_STATE_QUERY, (data: unknown) => {
    const f = waitFile(); if (!f || !data || typeof data !== "object") return;
    const w = loadWaiting(f).waits.filter(x => !x.stopped), q = data as BackgroundState;
    q.waits = (q.waits ?? 0) + w.length;
    const next = checks.next(); if (w.length && next !== undefined && (q.nextLook === undefined || next < q.nextLook)) q.nextLook = next;
  });
  // While this session works, due checks wait: a follow-up queued mid-turn arrives after the turn, often after the
  // reply already closed the wait, and several pile up (brook 11-04: four stale "no reply for N min" in a row).
  let working = false;
  const injectCheck = injector(pi, MSG_CHECK, (m, o) => talkSend(pi.sendMessage.bind(pi), m, o));
  const check = () => {
    if (working) return;
    if (ui && me) (ui as { setTitle?: (t: string) => void }).setTitle?.(me.name);
    let wakes: string[] = [];
    setWaiting(w => { const r = tick(w, new Map(board().map(x => [x.name, x.status ?? ""])), Date.now(), me ? inboxHeard(chatRoot(), me.name) : undefined); wakes = r.wakes; return { waits: r.waits, notices: r.notices }; });
    for (const text of wakes) injectCheck({ kind: "chat wake", summary: text.replace(/\s+/g, " ").split(". ")[0].slice(0, 160), text, details: { text } }, { triggerTurn: true, deliverAs: "followUp" });
  };

  const receive = (n: Note) => {
    setWaiting(w => receivedNote(w, n));  // the last message is theirs: I no longer wait on them
    talkSend(pi.sendMessage.bind(pi), { customType: MSG, display: true, details: n, content: format(n) }, DELIVERY);
  };

  // /talk (brook 11-08): hold job reports and session replies while brook talks here; /talk again lets them in.
  let talkUi: { setStatus(k: string, v: string | undefined): void } | undefined;
  const talkStatus = () => { talkUi?.setStatus?.(TALK_STATUS, talkText() || undefined); talkUi?.setStatus?.(TALK_QUEUE_STATUS, talkQueueText() || undefined); };
  onTalkChange(talkStatus);
  // brook 11-11: the batch delivered when talk ends is one injection row; talk_queue lets the agent peek meanwhile.
  registerMessageRenderer(pi, TALK_QUEUE_MSG, renderInjection);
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
    // brook 12-06: the board name is the Pi session name, one source of truth. A session without one gets its folder
    // name (kaji, mango-2), written back as its session name; learn always has its fixed name.
    const sid = ctx.sessionManager?.getSessionId?.();
    const base = nameBase(ctx.cwd, sid);
    if (OFF.has(slug(base)) || process.env.PHI_CHAT_OFF) return;  // brook's personal session stays out of project chat
    const own = pi.getSessionName()?.replace(/^π\s*-\s*/, "");
    parentName = process.env.PI_SUBAGENT_PARENT_SESSION ? nameOfSession(process.env.PI_SUBAGENT_PARENT_SESSION) : undefined;
    // A subagent whose name is not set yet (pi-subagents sets it before its first turn) waits as "<parent>/<role>".
    const wanted = fixedName(sid) ?? (own ? want(own) : parentName ? `${parentName}/${slug(process.env.PHI_AGENT || "worker")}` : undefined);
    const name = wanted && nameFree(wanted, sid) ? wanted : claimName(wanted ?? base, process.pid, undefined, sid);
    if (pi.getSessionName() !== name) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(name);
    const fam = new RegExp(`^${slug(base).replace(/[.]/g, "\\.")}(-\\d+)?$`);
    me = { name, cwd: ctx.cwd, pid: process.pid, session: sid, at: Date.now(), status: "idle", doing: "", ...(process.env.PI_SUBAGENT_PARENT_SESSION ? { parent: process.env.PI_SUBAGENT_PARENT_SESSION } : {}), ...(fam.test(name) ? {} : { chosen: true }) };
    room = join_(me, receive);
    ui = ctx.hasUI ? ctx.ui : undefined;
    statusSet.forget();
    title(ctx);
    check();
    clearInterval(timer); timer = singleInterval("chat-waits", () => { publish(); check(); }, TICK_MS);
  });
  // The terminal tab/pane title is the board name ("mango-2"), so Otty tabs match the board.
  // Pi rewrites the title on session_info_changed and some redraws; re-apply ours after it.
  const title = (ctx: ExtensionContext) => { if (me && ctx.hasUI) (ctx.ui as { setTitle?: (t: string) => void }).setTitle?.(me.name); };
  // A name set with /name (or chat set name=) becomes this session's board name: news-infra instead of mango-1.
  // Same session id, same history; the old name forwards so mail still arrives.
  // brook 12-15 (2g): the board name is the task name: at most 24 chars, never a prompt's first words; a subagent's is
  // "<parent>/<task-name>". The parent's board name is read once at start (its session id from PI_SUBAGENT_PARENT_SESSION).
  let parentName: string | undefined;
  const isSub = () => !!process.env.PI_SUBAGENT_PARENT_SESSION;
  const want = (raw: string) => parentName && raw.startsWith(`${parentName}/`) ? raw : boardName(raw, parentName, isSub());
  const rename = (wanted: string): string => {
    if (!me || !room) return "chat is not ready";
    const name = want(wanted), why = parentName ? undefined : nameProblem(wanted);
    if (name === me.name) return `Already "${name}".`;
    // Two subagents on the same task name get numbered (tools/kaji-quota-2); a top-level session is told it is taken.
    const free = nameFree(name, me.session) ? name : isSub() ? claimName(name, process.pid, undefined, me.session) : undefined;
    if (!free) return `"${name}" is taken by another live session.`;
    if (free === me.name) return `Already "${free}".`;
    const old = me.name;
    room = (room as any).rename(free);
    me = { ...me, name: free, chosen: true };
    return `Renamed "${old}" to "${free}"${why ? ` ("${wanted.trim().slice(0, 60)}" ${why}; names are short task names like kaji-quota)` : ""}. Messages to "${old}" still reach you.`;
  };
  pi.on("session_info_changed" as any, (e: { name?: string }, ctx: ExtensionContext) => {
    const fixed = fixedName(me?.session);
    if (e?.name && me && fixed && e.name !== fixed) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(fixed);
    else if (e?.name && me && want(e.name) !== me.name) {
      const r = rename(e.name);
      if (!r.startsWith("Renamed") && ctx.hasUI && !r.startsWith("Already")) ctx.ui.notify(r, "warning");
    }
    setTimeout(quietly(() => title(ctx)), 0);
  });
  // brook 11-09: running background jobs or subagents keep the board status busy after the turn ends, so a waiter
  // does not see "stopped without replying" while this session still works for it.
  const subs = new Set<string>();
  // brook 11-14 (4 false "news-infra stopped without replying" in a day): the local set is empty after a /reload and
  // misses runs adopted after it, so the background plugin's count of running helpers counts too.
  const bgBusy = () => { const b = backgroundState(pi); return subs.size > 0 || b.running > 0 || (b.subagents ?? 0) > 0; };
  const publish = () => { const s = working || bgBusy() ? "busy" : "idle"; if (room && board().find(x => x.name === me?.name)?.status !== s) room.update({ status: s }); };
  pi.events?.on?.(BACKGROUND_CHANGED, () => publish());
  pi.events?.on?.("subagent:async-started", (d: unknown) => { const r = d as { id?: unknown; sessionId?: unknown } | undefined; if (typeof r?.id === "string" && r.sessionId === me?.session) { subs.add(r.id); publish(); } });
  pi.events?.on?.("subagent:async-complete", (d: unknown) => { const r = d as { id?: unknown } | undefined; if (typeof r?.id === "string" && subs.delete(r.id)) publish(); });
  pi.on("agent_start", (_e, ctx) => { working = true; checks.hold(true); room?.update({ status: "busy" }); title(ctx); });
  pi.on("agent_end", () => { working = false; publish(); check(); checks.hold(false); });
  pi.on("session_shutdown", () => { checks.drop("chat"); clearInterval(timer); timer = undefined; room?.close(); room = undefined; });

  registerMessageRenderer(pi, MSG, (message: any, { expanded }: any, theme: any) => {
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
    `${p.name === me?.name ? "* " : "  "}${p.name}${p.session ? ` (${p.session})` : ""} [${p.status}]${p.workers ? ` +${p.workers} worker${p.workers > 1 ? "s" : ""}` : ""} ${p.cwd}\n    doing: ${p.doing || "-"}`).join("\n");

  /** Groups from the hub (GET /api/groups); none when it is not running. */
  const hubGroups = async (): Promise<{ id: string; members: string[] }[]> => {
    try {
      const token = readFileSync(remoteTokenPath, "utf8").trim();
      const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/groups`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(1500) });
      return res.ok ? ((await res.json()) as { groups?: { id: string; members: string[] }[] }).groups ?? [] : [];
    } catch { return []; }
  };
  const showGrouped = (ps: Peer[], groups: { id: string; members: string[] }[]) => {
    const parts = groupedBoard(ps, groups, board());
    if (parts.length === 1 && !parts[0].lead) return show(ps);
    return parts.map((g) => (g.lead
      ? [`${g.lead.name} leads:`, show([g.lead]), ...(g.members.length ? [show(g.members).replace(/^/gm, "    ")] : [])].join("\n")
      : `No group:\n${show(g.members)}`).replace(/^/gm, "    ".repeat(g.depth))).join("\n");
  };

  pi.registerTool({
    name: "chat",
    label: "Chat",
    description: "Chat with other Pi sessions on this Mac, instead of asking brook to relay. One conversation per pair of sessions. " +
      "send: a message to=session; it reaches them (wakes them if idle). " +
      "Message shape: `<kind>: <one line>` (kind = done | ask | blocked | fyi | decision), then at most 5 short lines; anything longer goes in a file and you send the path. An ask names one question and your recommended answer. A correction starts `fix to <time>:`. A session that is not running is an error: resend with queue:true to leave it in its inbox (no wait opens), or wake:true to start it and wait for the reply. " +
      "While the last message in a conversation is yours, you are waiting: one shared check for all open waits (chats, jobs, subagents): 30 min after the first opens, then 60 min, then you pick (check checkMinutes=N, for all of them). Any message from them ends the wait; you are also woken if they exit or stop without replying. " +
      "close: stop waiting on to=session (or to=\"all\"). " +
      "board: the active sessions and what each is doing (subagent workers as a count under their parent; all=true lists every live session, idle and workers too); doing=… publishes your own line, name=… renames this session (a short task name, at most 24 chars).",
    parameters: Type.Object({
      action: StringEnum(["send", "close", "board", "check", "set"]),
      to: Type.Optional(Type.String({ description: "Session name (unique prefix works)" })),
      message: Type.Optional(Type.String()),
      doing: Type.Optional(Type.String({ description: "board: one line on what this session is doing" })),
      name: Type.Optional(Type.String({ description: "board: give this session a task name (news-infra); the old name keeps forwarding" })),
      all: Type.Optional(Type.Boolean({ description: "board: every live session, not just the active top-level ones" })),
      queue: Type.Optional(Type.Boolean({ description: "send: the session is not running; leave the message in its inbox, open no wait" })),
      wake: Type.Optional(Type.Boolean({ description: "send: the session is not running; leave the message and start it, then wait for the reply" })),
      checkMinutes: Type.Optional(Type.Number({ minimum: 1, maximum: 1440, description: "check: the next shared check (all open waits) in this many minutes" })),
    }),
    renderCall(args, theme) {
      return new Text(nativeCallText("chat", args, theme), 0, 0);
    },
    renderResult(r, _o, theme, context) {
      const n = (r.details as { sent?: Note & { to: string } } | undefined)?.sent;
      const t = r.content[0]?.type === "text" ? r.content[0].text : "";
      if (!n) return new Text(theme.fg(context.isError ? "error" : "muted", t), 0, 0);
      return new Text(`${theme.fg("accent", `to ${n.to}`)}\n${n.text}`, 0, 0);
    },
    async execute(_id, p, _signal, _update, _ctx: ExtensionContext) {
      let woke: Promise<boolean> | undefined;
      const groups = p.action === "board" || p.action === "set" ? await hubGroups() : [];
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
          return [...out, `You are "${me!.name}".`, (() => { const rows = p.all ? board() : activeBoard(); return showGrouped(me && !rows.some(r => r.name === me!.name) && !p.all ? [...rows, { ...me, workers: undefined }] : rows, groups); })(), ...(p.all ? [] : ["(active only; all=true for every live session)"])].join("\n");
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
          if (!(typeof p.checkMinutes === "number" && p.checkMinutes >= 1)) return "check needs checkMinutes (or chat close to stop waiting)";
          return checks.pick(p.checkMinutes) ? `Next check in ${p.checkMinutes} min, for every open wait.` : "Nothing to wait on.";
        }
        if (!p.to || !p.message) return "send needs to and message";
        const to = find(p.to, undefined, me.name);
        if (typeof to !== "string") return to.error;
        const live = isLive(to);
        // brook 12-11: a send to a session that is not running fails loudly; queue or wake are explicit choices.
        if (!live && !p.queue && !p.wake) throw new Error(`"${to}" is not running; nobody will read this until it is restarted. Resend with queue:true to leave it in its inbox, or wake:true to start it.`);
        const n = send(me.name, to, p.message);
        sent = { ...n, to };
        if (!live && !p.wake) return `Queued in ${to}'s inbox. "${to}" is not running; it reads this only when restarted. No wait opened.`;
        if (!live) woke = startAsleep(to, chatRoot(), Date.now(), wakeDeps.launch);
        // The last message is mine: I wait, and the clock (30, then 60 min) restarts.
        setWaiting(w => sentNote(w, { to, at: n.at, message: p.message }, live));
        const next = checks.next();
        return `Sent to ${to}.` + (!live ? ` "${to}" was not running; starting it now, it reads this when it comes up.` : " Its answer will arrive as a message.") +
          (next ? ` Next check ${clock(next)} if no reply.` : "");
      })();
      const details = p.action === "send" && sent ? { sent } : {};
      sent = undefined;
      const started = woke ? await woke.catch(() => false) : undefined;
      const out = started === false ? `${text} (It was started in the last 10 min or has no folder, so it was not started again.)` : text;
      return { content: [{ type: "text", text: out }], details };
    },
  });
}
