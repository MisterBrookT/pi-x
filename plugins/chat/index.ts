/**
 * Sessions coordinate with each other directly, so brook only hears about real decisions.
 *
 * Tool `chat` (brook 12-17: "chat is only send and receive"): send, board (live sessions and what they do), set.
 * A reply is just a message; nothing waits on it.
 */
import { callText } from "../shared/call-text.ts";
import { registerRenderer } from "../shared/message-renderer.ts";
import { hostBridge, needsHost, quietly } from "../shared/host-services.ts";
import { interval } from "../shared/timers.ts";
import { StringEnum } from "@earendil-works/pi-ai";
import { keepMessages } from "../shared/kept.ts";
import { keptVia, talkVia } from "../shared/talk-send.ts";
import { loadTalk, onTalkChange, setTalk, talkQueueList, talkQueueRead, talkQueueText, talkText, TALK_QUEUE_MSG, TALK_QUEUE_STATUS, TALK_STATUS } from "../shared/talk.ts";
import { renderInjection } from "../shared/injection.ts";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { execFile } from "node:child_process";
import { activeBoard, board, boardName, groupedBoard, chatRoot, claimName, fixedName, isLive, peerByName, nameBase, nameFree, nameOfSession, nameProblem, slug, find, send, join_, type Note, type Peer } from "./chat.ts";
import { BACKGROUND_CHANGED, backgroundState } from "../shared/background-state.ts";

type Launch = (cwd: string, session?: string) => Promise<void>;
/** What the Phi app lends chat (plugins/chat/host.ts): waking a session that is not running, the hub's groups. */
export interface ChatHost {
	/** Start a session that is asleep in its own folder (once per cooldown); `launch` is the test seam. */
	wake(name: string, root: string, now: number, launch?: Launch): Promise<boolean>;
	/** The pid of a live Pi in the host's tmux server for this session id. */
	livePiPid(session: string): Promise<number | undefined>;
	/** The hub's groups of sessions (GET /api/groups); none when it is not running. */
	groups(): Promise<{ id: string; members: string[] }[]>;
}
const NO_WAKE = needsHost("chat wake", "the tmux server that starts a session in its folder");

/** Every chat message to a live session arrives like a user steer (brook 11-09: "only steer is needed, that is much
 *  more simple"): busy, at its next step mid-job; idle, it starts a turn. */
const DELIVERY = { triggerTurn: true, deliverAs: "steer" as const };
const TICK_MS = 30_000;  // safety net only: busy moves on events first

const MSG = "phi-chat";
/** Sessions that never join chat. */
const OFF = new Set<string>();

const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS;
/** phi 2026-12-26: a session opened after 12 days took its old mail as new work. Mail that waited over an hour says when it was sent. */
function sentLine(at: number | undefined, now: number): string {
  if (!at || now - at <= HOUR_MS) return "";
  const days = Math.floor((now - at) / DAY_MS), n = days || Math.floor((now - at) / HOUR_MS);
  return `, sent ${new Date(at).toLocaleString("sv-SE").slice(5, 16)}, ${n} ${days ? "day" : "hour"}${n > 1 ? "s" : ""} ago`;
}
/** Mail that is all over a day old is shown and starts no turn. */
const allOld = (sentAt: (number | undefined)[]) => sentAt.every(at => !!at && Date.now() - at > DAY_MS);

/** brook 11-10: the delivered text is the sender, the message and one short line. No thread ids. */
export function format(n: Pick<Note, "from" | "text"> & { at?: number }, now = Date.now()): string {
  return `[chat from "${n.from}"${sentLine(n.at, now)}]\n\n${n.text}\n\n${replyLine(n.from)}`;
}
// brook 12-15 (coordination review 2b): the message's kind (done/fyi vs ask) says whether a reply is wanted.
const replyLine = (from: string) => `(reply: chat send to="${from}")`;

/** Test seam: how wake:true starts a session (default: alert.ts launches Pi). */
export const wakeDeps: { launch?: Launch } = {};
/** Test seam: how the tmux command that passes pane titles out runs. */
export const titleDeps: { tmux: (args: string[]) => void } = {
  tmux: args => { execFile("tmux", args, { timeout: 5_000 }, quietly(() => {})); },
};
// brook 12-20: Otty labels a sidebar row by the terminal's OSC 0/2 title. A Pi in tmux sets its pane title, but tmux only
// passes it to the attached terminal with set-titles on, so `tmux -L phi-hub attach` rows showed the command. tmux runs
// this against our own session ($TMUX names the socket), so every Phi tmux server gets it with no server config.
function passTitleOut() {
  const pane = process.env.TMUX_PANE;
  if (!process.env.TMUX || !pane) return;
  titleDeps.tmux(["set-option", "-t", pane, "set-titles", "on", ";", "set-option", "-t", pane, "set-titles-string", "#{pane_title}"]);
}

export default function (pi: ExtensionAPI) {
  const bridge = hostBridge<ChatHost>("chat");
  const host = () => bridge.get();
  bridge.bind(pi);
  keepMessages(pi, list => {
    const note = (k: (typeof list)[number]) => k.m.customType === MSG ? k.m.details as Note : undefined, old = allOld(list.map(k => note(k)?.at));
    return list.map(k => { const n = note(k); return n ? { ...k, m: { ...k.m, content: format(n) }, o: old ? { triggerTurn: false } : k.o } : k; });
  });
  let me: Peer | undefined;
  let room: ReturnType<typeof join_> | undefined;
  let sent: (Note & { to: string }) | undefined;  // last message sent, rendered as a bubble in this pane

  let timer: ReturnType<typeof setInterval> | undefined;
  let working = false;
  const receive = (n: Note, mail: Note[]) => {
    talkVia(pi)({ customType: MSG, display: true, details: { ...n, kept: n.id }, content: format(n) }, allOld(mail.map(m => m.at)) ? { triggerTurn: false } : DELIVERY);
  };

  // /talk (brook 11-08): hold job reports and session replies while brook talks here; /talk again lets them in.
  let talkUi: { setStatus(k: string, v: string | undefined): void } | undefined;
  const talkStatus = () => { talkUi?.setStatus?.(TALK_STATUS, talkText() || undefined); talkUi?.setStatus?.(TALK_QUEUE_STATUS, talkQueueText() || undefined); };
  onTalkChange(talkStatus);
  // brook 11-11: the batch delivered when talk ends is one injection row; talk_queue lets the agent peek meanwhile.
  registerRenderer(pi, TALK_QUEUE_MSG, renderInjection);
  pi.registerTool({
    name: "talk_queue",
    label: "Talk queue",
    description: "While talk mode is on, chat messages, subagent notices and 4u batches wait in a queue (delivered as one batch when talk ends). " +
      "list: the queued items (id, kind, one line). read id=…: the full text of one item; it stays queued.",
    parameters: Type.Object({ action: StringEnum(["list", "read"]), id: Type.Optional(Type.String()) }),
    async execute(_id, p) {
      const out = (x: string) => ({ content: [{ type: "text" as const, text: x }], details: {} });
      if (p.action === "read") { const x = p.id ? talkQueueRead(p.id) : undefined; return out(x ?? `no queued item ${p.id ?? ""}`.trim()); }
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
    // /reload emits session_shutdown before this event. Rejoining is required: the old room wrote gone.
    room?.close(); room = undefined; me = undefined;
    talkUi = ctx.ui;
    bridge.bind(pi);
    { const sid = ctx.sessionManager?.getSessionId?.(); if (sid) loadTalk(sid, keptVia(pi)); }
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
    title(ctx); passTitleOut();
    setTimeout(quietly(() => title(ctx)), 0);  // Pi writes "π - name - cwd" after extensions start
    clearInterval(timer); timer = interval("chat-board", () => publish(), TICK_MS, pi);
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
  // brook 11-09: running background jobs or subagents keep the board status busy after the turn ends.
  const subs = new Set<string>();
  // The local set is empty after a /reload and misses runs adopted after it, so the background plugin's count counts too.
  const bgBusy = () => { const b = backgroundState(pi); return subs.size > 0 || b.running > 0 || (b.subagents ?? 0) > 0; };
  const publish = () => { const s = working || bgBusy() ? "busy" : "idle"; if (room && board().find(x => x.name === me?.name)?.status !== s) room.update({ status: s }); };
  pi.events?.on?.(BACKGROUND_CHANGED, () => publish());
  pi.events?.on?.("subagent:async-started", (d: unknown) => { const r = d as { id?: unknown; sessionId?: unknown } | undefined; if (typeof r?.id === "string" && r.sessionId === me?.session) { subs.add(r.id); publish(); } });
  pi.events?.on?.("subagent:async-complete", (d: unknown) => { const r = d as { id?: unknown } | undefined; if (typeof r?.id === "string" && subs.delete(r.id)) publish(); });
  pi.on("agent_start", (_e, ctx) => { working = true; room?.update({ status: "busy" }); title(ctx); });
  pi.on("agent_end", (_e, ctx) => { working = false; publish(); title(ctx); });
  pi.on("session_shutdown", (event: { reason?: string }) => {
    clearInterval(timer); timer = undefined;
    // Reloads and release flips keep the session alive. The autoreloader sets PHI_RESTARTING before execve.
    if (event.reason === "reload" || process.env.PHI_RESTARTING === "1") room?.pause?.(); else room?.close();
    room = undefined;
  });

  registerRenderer(pi, MSG, (message: any, { expanded }: any, theme: any) => {
    const n = message.details as Note;
    // brook 11-05: a card like a tool call (Pi's box): the sender on top, the message as markdown below (all of it,
    // as Pi shows it), and the reply line only when expanded (ctrl+o).
    const box = new Box(1, 1, (t: string) => theme.bg("customMessageBg", t));
    const sent = /^\[chat from "[^"]*", (sent [^\]]+)\]/.exec(String(message.content))?.[1];
    box.addChild(new Text(theme.bold(n.from) + (sent ? theme.fg("dim", `  ${sent}`) : ""), 0, 0));
    box.addChild(new Markdown(n.text.trim(), 0, 0, getMarkdownTheme()));
    if (expanded) box.addChild(new Text(theme.fg("dim", replyLine(n.from)), 0, 0));
    return box;
  });


  const show = (ps: Peer[]) => ps.map((p) =>
    `${p.name === me?.name ? "* " : "  "}${p.name}${p.session ? ` (${p.session})` : ""} [${p.status}]${p.workers ? ` +${p.workers} worker${p.workers > 1 ? "s" : ""}` : ""} ${p.cwd}\n    doing: ${p.doing || "-"}`).join("\n");

  /** Groups from the hub (GET /api/groups); none when it is not running. */
  const hubGroups = async (): Promise<{ id: string; members: string[] }[]> => {
    try { return await host().groups?.() ?? []; } catch { return []; }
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
      "Message shape: `<kind>: <one line>` (kind = done | ask | blocked | fyi | decision), then at most 5 short lines; anything longer goes in a file and you send the path. An ask names one question and your recommended answer. A correction starts `fix to <time>:`. A session that is not running is an error: resend with queue:true to leave it in its inbox, or wake:true to start it. A reply is just a message. " +
      "board: the active sessions and what each is doing (subagent workers as a count under their parent; all=true lists every live session, idle and workers too); doing=… publishes your own line, name=… renames this session (a short task name, at most 24 chars).",
    parameters: Type.Object({
      action: StringEnum(["send", "board", "set"]),
      to: Type.Optional(Type.String({ description: "Session name (unique prefix works)" })),
      message: Type.Optional(Type.String()),
      doing: Type.Optional(Type.String({ description: "board: one line on what this session is doing" })),
      name: Type.Optional(Type.String({ description: "board: give this session a task name (news-infra); the old name keeps forwarding" })),
      all: Type.Optional(Type.Boolean({ description: "board: every live session, not just the active top-level ones" })),
      queue: Type.Optional(Type.Boolean({ description: "send: the session is not running; leave the message in its inbox" })),
      wake: Type.Optional(Type.Boolean({ description: "send: the session is not running; leave the message and start it" })),
    }),
    renderCall(args, theme) {
      const shown = [args.action, args.action === "send" ? args.to : ""].map(callText).filter(Boolean).join(" ");
      return new Text(theme.fg("toolTitle", theme.bold("chat")) + (shown ? " " + theme.fg("accent", shown) : ""), 0, 0);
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
      const text = await (async (): Promise<string> => {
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
        if (!p.to || !p.message) return "send needs to and message";
        const to = find(p.to, undefined, me.name);
        if (typeof to !== "string") return to.error;
        const live = isLive(to), peer = peerByName(to);
        if (!live && p.wake && !host().wake) throw new Error(`${NO_WAKE}. Nothing was sent; resend with queue:true to leave it in ${to}'s inbox.`);
        const livePid = peer?.session ? await host().livePiPid?.(peer.session) : undefined;
        if (!live && livePid && p.wake) throw new Error(`"${to}" is not on the board, but session ${peer?.session} already has a live Pi (pid ${livePid}); refusing a duplicate.`);
        // brook 12-11: a send to a session that is not running fails loudly; queue or wake are explicit choices.
        if (!live && !p.queue && !p.wake) throw new Error(`"${to}" is not running; nobody will read this until it is restarted. Resend with queue:true to leave it in its inbox, or wake:true to start it.`);
        const n = send(me.name, to, p.message);
        sent = { ...n, to };
        if (!live && !p.wake) return `Queued in ${to}'s inbox. "${to}" is not running; it reads this only when restarted.`;
        if (!live) woke = host().wake!(to, chatRoot(), Date.now(), wakeDeps.launch);
        return `Sent to ${to}.` + (!live ? ` "${to}" was not running; starting it now, it reads this when it comes up.` : "");
      })();
      const details = p.action === "send" && sent ? { sent } : {};
      sent = undefined;
      const started = woke ? await woke.catch(() => false) : undefined;
      const out = started === false ? `${text} (It was started in the last 10 min or has no folder, so it was not started again.)` : text;
      return { content: [{ type: "text", text: out }], details };
    },
  });
}
