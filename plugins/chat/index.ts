/**
 * Sessions coordinate with each other directly, so brook only hears about real decisions.
 *
 * Tool `chat`: board (who is doing what, who claims what), set (my doing / claims), send (one kind, like a normal chat).
 * - Every message wakes the receiver (until the hop limit). wait=true keeps the sender waiting for an answer.
 * - Claims are enforced: edit / write on a file another live session claims is blocked with "ask <owner> first".
 */
import { toolSummary } from "../core/tool-summary.ts";
import { singleInterval } from "../core/single-timer.ts";
import { statusOnce } from "../core/status-once.ts";
import { injector } from "../core/inject.ts";
import { onTalkChange, setTalk, talkSend, talkText, TALK_STATUS , loadTalk } from "../core/talk.ts";
import { HELPER_STUCK } from "../core/helper-stuck.ts";
import { recentAutoClosed } from "../core/auto-close.ts";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Markdown, Text } from "@earendil-works/pi-tui";
import { getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { basename, resolve } from "node:path";
import { Type } from "typebox";
import { board, chatRoot, claimName, nameBase, nameFree, retireName, slug, find, KINDS, MAX_HOPS, owner, send, wakes, join_, type Kind, type Note, type Peer } from "./chat.ts";
import { CHAT_WAITING } from "../core/chat-waiting.ts";
import { BACKGROUND_CHANGED, BACKGROUND_STATE_QUERY, backgroundState, type BackgroundState } from "../core/background-state.ts";
import { clock } from "../core/check-schedule.ts";
import { inboxHeard, asksBack, delegated, holdWait, receivedProgress, keepDelegatedWait, promisesMore, startedThread, checkFor, closeWaits, setCheck, loadWaiting, noticeText, receivedNote, sameWaiting, saveWaiting, sentNote, stoppedText, tick, waitingLines, waitingPath, waitingText, type Waiting } from "./waiting.ts";

const WAIT_STATUS = "pix-chat";
/** Every chat message to a live session arrives like a user steer (brook 11-09: "only steer is needed, that is much
 *  more simple"): busy, at its next step mid-job; idle, it starts a turn. A capped note (no wake) shows without a turn. */
export const noteDelivery = (wake: boolean) => wake ? { triggerTurn: true, deliverAs: "steer" as const } : { triggerTurn: false };
const WAITS_STATUS = "pix-chat-waits";  // the footer shows this on its own line
const STOPPED_STATUS = "pix-chat-stopped";  // "pix stopped without replying": the status row, never "Waiting on"
const TICK_MS = 30_000;

const MSG = "pix-chat";
const MSG_CHECK = "pix-chat-check";
/** Sessions that never join chat. (4u joins: it hands work out and gets replies back here.) */
const OFF = new Set<string>();

const REPLY = `Reply with chat send to="{from}" thread="{thread}" if you need to (add grant=[path] to let them edit a file you claim); settle it yourselves and involve brook only for things that leave this machine, deletions, or a conflict you cannot resolve.{grant}`;

/**
 * Wake on this message? Past the hop cap only the loop is stopped: a capped message that answers a wait the
 * receiver has open (it asked with wait=true) still wakes it (brook 11-03: a capped reply sat unseen).
 */
export const wakeFor = (n: Note, waits: { thread: string }[]) => wakes(n) || waits.some(x => x.thread === n.thread);

export function format(n: Note, answersWait = false): string {
  const how = REPLY.replaceAll("{from}", n.from).replaceAll("{thread}", n.thread)
    .replace("{grant}", n.grant?.length ? ` You may now edit: ${n.grant.join(", ")}.` : "");
  const stop = n.hop < MAX_HOPS ? "" : answersWait
    ? `\n\nThis answers the wait you had open, so it woke you. The thread hit the ${MAX_HOPS}-reply limit: do not reply on it; use the answer, and if something is still open start a new thread or tell brook.`
    : `\n\nThis thread hit the ${MAX_HOPS}-reply limit, so it did not wake you. Do not reply automatically; tell brook what is open.`;
  return `[chat ${n.kind} from session "${n.from}", thread ${n.thread}]\n\n${n.text}\n\n${how}${stop}`;
}

export default function (pi: ExtensionAPI) {
  let me: Peer | undefined;
  let room: ReturnType<typeof join_> | undefined;
  let sent: (Note & { to: string }) | undefined;  // last message sent, rendered as a bubble in this pane
  const granted = new Set<string>();  // files other sessions explicitly let me edit
  const hops = new Map<string, number>();  // thread -> hop of the last message seen, so my reply goes one higher

  // Who I wait on (asks/handoffs without a reply), shown quietly in the footer and kept across /reload.
  let ui: { setStatus?: (key: string, text?: string) => void } | undefined;
  const statusSet = statusOnce();
  let timer: ReturnType<typeof setInterval> | undefined, shown: string | undefined;
  const waitFile = () => me && waitingPath(chatRoot(), me.name);
  const goalActive = () => { let on = false; try { on = !!backgroundState(pi).goal?.active; } catch {} return on; };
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
  };
  // A reply I wait for is background work another session does: it counts like a running job (goal, phone),
  // and its health check is a next check time like a job's. It is not a local process, so autoreload ignores it.
  pi.events?.on?.(BACKGROUND_STATE_QUERY, (data: unknown) => {
    const f = waitFile(); if (!f || !data || typeof data !== "object") return;
    const w = loadWaiting(f).waits.filter(x => !x.stopped), q = data as BackgroundState;
    q.waits = (q.waits ?? 0) + w.length;
    for (const x of w) if (x.check && (q.nextLook === undefined || x.check.next < q.nextLook)) q.nextLook = x.check.next;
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
    hops.set(n.thread, n.hop);
    const f = waitFile(), open = f ? loadWaiting(f).waits : [];  // read before the reply settles the wait
    setWaiting(w => receivedProgress(w, n) ?? receivedNote(w, n));
    for (const f of n.grant ?? []) granted.add(f);
    const answers = open.some(x => x.thread === n.thread);
    // Goal on and the thread is work I handed out, but it hit the reply cap: I cannot answer on it, so keep waiting
    // on the other side until it finishes (its next message still wakes me), instead of the goal seeing nothing pending.
    // A progress reply on work I handed out ("results later") does not end the wait either (brook 11-04: it did, and the goal woke 5 times).
    if (f && goalActive() && delegated(f, n.thread) && (n.hop >= MAX_HOPS || promisesMore(n.text)))
      setWaiting(w => keepDelegatedWait(w, n, n.hop >= MAX_HOPS && !promisesMore(n.text) ? "results (capped thread)" : "results promised"));
    talkSend(pi.sendMessage.bind(pi), { customType: MSG, display: true, details: n, content: format(n, answers) },
      noteDelivery(wakeFor(n, open)));
  };

  // /talk (brook 11-08): hold job reports and session replies while brook talks here; /talk again lets them in.
  let talkUi: { setStatus(k: string, v: string | undefined): void } | undefined;
  onTalkChange(() => talkUi?.setStatus?.(TALK_STATUS, talkText() || undefined));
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
    ctx.ui?.setStatus?.(TALK_STATUS, talkText() || undefined);
    // Names are the folder name only (kaji, mango-2), never a task title or a "π - " prefix.
    const base = nameBase(ctx.cwd, ctx.sessionManager?.getSessionId?.());
    if (OFF.has(slug(base)) || process.env.PIX_CHAT_OFF) return;  // brook's personal session stays out of project chat
    const name = claimName(base, process.pid, undefined, ctx.sessionManager?.getSessionId?.());
    // Keep Pi's own session name (Remote list, /resume) in step; the id and routing stay the same.
    const named = pi.getSessionName();
    if (named && named !== name) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(name);
    const fam = new RegExp(`^${slug(base).replace(/[.]/g, "\\.")}(-\\d+)?$`);
    me = { name, cwd: ctx.cwd, pid: process.pid, session: ctx.sessionManager?.getSessionId?.(), at: Date.now(), status: "idle", doing: "", claims: [], ...(fam.test(name) ? {} : { chosen: true }) };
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
  // Same session id, same history; the old name forwards so threads and mail still arrive.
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
    setTimeout(() => title(ctx), 0);
  });
  // A stuck helper shows on the board's doing line ("worker stuck: …"); status stays exactly busy/idle for waiters.
  let doingBefore: string | undefined;
  pi.events.on(HELPER_STUCK, (text: unknown) => {
    const t = typeof text === "string" ? text : "";
    const cur = board().find(x => x.name === me?.name)?.doing;
    if (t) { if (!cur?.startsWith("stuck: ")) doingBefore = cur; room?.update({ doing: `stuck: ${t}` }); }
    else if (cur?.startsWith("stuck: ")) room?.update({ doing: doingBefore ?? "" });
  });
  // brook 11-09: running background jobs or subagents keep the board status busy after the turn ends, so a waiter
  // does not see "stopped without replying" while this session still works for it.
  const subs = new Set<string>();
  const bgBusy = () => subs.size > 0 || backgroundState(pi).running > 0;
  const publish = () => { const s = working || bgBusy() ? "busy" : "idle"; if (room && board().find(x => x.name === me?.name)?.status !== s) room.update({ status: s }); };
  pi.events?.on?.(BACKGROUND_CHANGED, () => publish());
  pi.events?.on?.("subagent:async-started", (d: unknown) => { const r = d as { id?: unknown; sessionId?: unknown } | undefined; if (typeof r?.id === "string" && r.sessionId === me?.session) { subs.add(r.id); publish(); } });
  pi.events?.on?.("subagent:async-complete", (d: unknown) => { const r = d as { id?: unknown } | undefined; if (typeof r?.id === "string" && subs.delete(r.id)) publish(); });
  pi.on("agent_start", (_e, ctx) => { working = true; room?.update({ status: "busy" }); title(ctx); });
  pi.on("agent_end", () => { working = false; publish(); check(); });
  pi.on("session_shutdown", () => { clearInterval(timer); timer = undefined; room?.close(); room = undefined; });

  // Enforce claims on file edits.
  pi.on("tool_call", (event, ctx) => {
    if (!me || (event.toolName !== "edit" && event.toolName !== "write")) return;
    const path = (event.input as { path?: string }).path;
    if (!path) return;
    const abs = resolve(ctx.cwd, path);
    const o = owner(abs, me.name) ?? owner(path, me.name);
    if (o && !granted.has(abs)) return { block: true, reason: `${abs} is claimed by session "${o.name}" (doing: ${o.doing || "?"}). ` +
      `Ask it: chat send to="${o.name}" naming the file. Do not work around this with bash. ` +
      `When the owner allows it, it sends chat with grant=["${abs}"] (or drops the claim), and the edit will pass.` };
  });

  pi.registerMessageRenderer(MSG, (message, { expanded }, theme) => {
    const n = message.details as Note;
    // brook 11-05: a card like a tool call (Pi's box): sender + thread on top, the message as markdown below (all of it,
    // as Pi shows it), and the reply boilerplate only when expanded (ctrl+o).
    const box = new Box(1, 1, (t: string) => theme.bg("customMessageBg", t));
    box.addChild(new Text(`${theme.bold(n.from)}  ${theme.fg("dim", `thread ${n.thread}`)}`, 0, 0));
    box.addChild(new Markdown(n.text.trim(), 0, 0, getMarkdownTheme()));
    if (expanded) box.addChild(new Text(theme.fg("dim", format(n).split(n.text.trim()).pop()!.trim()), 0, 0));
    return box;
  });


  const show = (ps: Peer[]) => ps.map((p) =>
    `${p.name === me?.name ? "* " : "  "}${p.name}${p.session ? ` (${p.session})` : ""} [${p.status}] ${p.cwd}\n    doing: ${p.doing || "-"}\n    claims: ${(p.claims ?? []).join(", ") || "-"}`).join("\n");

  pi.registerTool({
    name: "chat",
    label: "Chat",
    description: "Chat with other Pi sessions on this Mac, instead of asking brook to relay. " +
      "send: a message to=session; it always reaches them (wakes them if idle). To answer, send on the same thread. " +
      "wait: a new message (no thread) waits by default (waiting row; batched checks after 15 min, then 30 min, then you choose; checkMinutes overrides, check=off stops); a reply on a thread does not; an FYI with no work must start with \"FYI\" (no wait). " +
      "grant=[path]: let them edit a file you claim. " +
      "board: who is doing what and who claims which files / machines / services. " +
      "set: publish what I am doing and what I claim (absolute file paths, or names like a800c, nd-fresh); other sessions cannot edit my claimed files. " +
      "close: stop waiting (thread, or to=session). check: keep=true thread holds a wait until the final answer (progress replies do not end it); after the default checks, pick the next one (thread + checkMinutes, or check=off). " +
      "Before editing files or using machines another session might own, check the board; if claimed, ask the owner.",
    parameters: Type.Object({
      action: StringEnum(["board", "set", "send", "close", "check"]),
      to: Type.Optional(Type.String({ description: "Session name (unique prefix works)" })),
      kind: Type.Optional(StringEnum([...KINDS], { description: "Old field, ignored: every message is chat" })),
      wait: Type.Optional(Type.Boolean({ description: "send: you expect an answer (shows as waiting; check= can wake you). Default true for a new message (batched checks after 15 min then 30 min, then choose the next interval), false for a reply on a thread, except with a goal on a reply on a thread you started keeps waiting (a new thread always waits unless the message starts with \"FYI\")" })),
      message: Type.Optional(Type.String()),
      label: Type.Optional(Type.String({ maxLength: 60, description: "wait: a short task summary (≤40 chars) shown in your footer while you wait, e.g. 'restyle leaderboard'" })),
      thread: Type.Optional(Type.String({ description: "Thread id when replying; close: the wait to stop (or to= a session to close all waits on it, or thread=\"all\")" })),
      doing: Type.Optional(Type.String({ description: "set: one line on what this session is doing" })),
      name: Type.Optional(Type.String({ description: "set: give this session a task name (news-infra) instead of the folder name; the old name keeps forwarding" })),
      claims: Type.Optional(Type.Array(Type.String(), { description: "set: full list of claims (replaces the old list)" })),
      grant: Type.Optional(Type.Array(Type.String(), { description: "send: claimed files the receiver may now edit" })),
      check: Type.Optional(StringEnum(["off", "fixed", "exponential"], { description: "wait: when to wake you to check on it if no reply came (like a background job). A new message joins batched checks after 15 min then 30 min, then the model chooses the next interval; other waits default off. check action: off stops checking. You are also woken at once if the receiver exits or stops working without replying." })),
      keep: Type.Optional(Type.Boolean({ description: "check: hold this wait until the final answer; progress replies on the thread do not end it (chat close ends it)" })),
      checkMinutes: Type.Optional(Type.Number({ minimum: 1, maximum: 1440, description: "send: first check after this many minutes (default 15); fixed repeats it, exponential doubles it up to 1 h. check action: the next check in this many minutes (then every N), required unless check=off" })),
    }),
    renderCall(args, theme) {
      return new Text(theme.fg("muted", `chat ${toolSummary("chat", args).detail}`), 0, 0);
    },
    renderResult(r, _o, theme, context) {
      const n = (r.details as { sent?: Note & { to: string } } | undefined)?.sent;
      const t = r.content[0]?.type === "text" ? r.content[0].text : "";
      if (!n) return new Text(theme.fg(context.isError ? "error" : "muted", t), 0, 0);
      return new Text(`${theme.fg("accent", `${n.kind} to ${n.to}`)}${theme.fg("dim", `, thread ${n.thread}`)}\n${n.text}`, 0, 0);
    },
    async execute(_id, p, _signal, _update, ctx: ExtensionContext) {
      const text = ((): string => {
        if (!me || !room) return "chat is not ready";
        // brook 11-09: the board is where 4u reads open sessions and the last day's auto-closed ones (not its system prompt).
        if (p.action === "board") { const closed = recentAutoClosed(); return `You are "${me.name}".\n${show(board())}${closed.length ? `\nAuto-closed idle sessions (last 24h; still in Resume):\n${closed.map(c => `  ${c.name} (${c.id}): ${c.summary}`).join("\n")}` : ""}`; }
        if (p.action === "close") {
          const which = p.thread ?? p.to; if (!which) return "close needs thread (or to, or thread=\"all\")";
          let closed: { what?: string; to: string }[] = [];
          setWaiting(w => { const r = closeWaits(w, which); closed = r.closed; return r.w; });
          return closed.length ? `Stopped waiting on: ${closed.map(x => `${x.to}${x.what ? ` (${x.what})` : ""}`).join("; ")}.` : "No open wait matches.";
        }
        if (p.action === "check" && (p as any).keep) {
          if (!p.thread) return "keep needs thread";
          let found = false;
          setWaiting(w => { const r = holdWait(w, p.thread!); found = r.found; return r.w; });
          return found ? "Holding this wait until its final answer: replies on the thread no longer end it. chat close thread=… ends it." : "No open wait on that thread.";
        }
        if (p.action === "check") {
          const pick = (p as any).check === "off" ? "off" : (p as any).checkMinutes;
          if (!p.thread || (pick !== "off" && !(typeof pick === "number" && pick >= 1))) return "check needs thread and checkMinutes (minutes to the next check), or check=off";
          let found = false;
          setWaiting(w => { const r = setCheck(w, p.thread!, pick); found = r.found; return r.w; });
          return !found ? "No open wait on that thread." : pick === "off" ? "No more checks on that wait (still waiting for the answer)." : `Next check in ${pick} min, then every ${pick} min.`;
        }
        if (p.action === "set" && (p as any).name) {
          const r = rename((p as any).name);
          if (r.startsWith("Renamed")) (pi as { setSessionName?: (n: string) => void }).setSessionName?.(me!.name);
          if (p.doing === undefined && !p.claims) return r;
          if (!r.startsWith("Renamed") && !r.startsWith("Already")) return r;
        }
        if (p.action === "set") {
          const claims = p.claims?.map((c) => (c.includes("/") ? resolve(ctx.cwd, c) : c));
          const clash = (claims ?? []).map((c) => [c, owner(c, me!.name)] as const).filter(([, o]) => o);
          if (clash.length) return `Not set: ${clash.map(([c, o]) => `${c} is claimed by ${o!.name}`).join("; ")}. Ask them first.`;
          room.update({ ...(p.doing !== undefined && { doing: p.doing }), ...(claims && { claims }) });
          return `Board updated.\n${show(board().filter((x) => x.name === me!.name))}`;
        }
        if (!p.to || !p.message) return "send needs to and message";
        const to = find(p.to, undefined, me.name);
        if (typeof to !== "string") return to.error;
        // One kind. Old kinds map to chat; ask/handoff still mean "I wait for an answer".
        const kind: Kind = "chat";
        // Default: a new message expects an answer (waiting row + check every 5 min); a reply on a thread does not. wait=false opts out.
        // With a goal on, a reply on a thread I started (work I handed out) keeps waiting for its result (brook 11-04:
        // "results to this thread" replies left the goal with 0 waits, so it woke itself to say "still waiting").
        const f0 = waitFile();
        // A new thread hands off work: it always waits until the reply (brook 11-09: "no 'Waiting on pix' row... the ui
        // should be stable"); wait=false only skips it for an FYI (no work) or a reply on a thread.
        const fyi = /^\s*FYI\b/i.test(p.message);
        const waits = (!p.thread && !fyi) || ((p as any).wait ?? (p.kind === "ask" || p.kind === "handoff" || (!!f0 && !!p.thread && delegated(f0, p.thread) && goalActive()) || asksBack(p.message)));
        const newWait = waits && (p as any).wait === undefined && !p.thread && p.kind !== "handoff" && p.kind !== "ask";
        const hop = p.thread ? (hops.get(p.thread) ?? 0) + 1 : 0;
        const grant = p.grant?.map((g) => resolve(ctx.cwd, g));
        const n = send(me.name, to, kind, p.message, { thread: p.thread, hop, grant });
        hops.set(n.thread, hop);
        if (!p.thread && f0) startedThread(f0, n.thread);
        sent = { ...n, to };
        const live = board().some((x) => x.name === to);
        const chk = waits ? checkFor(p.kind === "handoff" ? "handoff" : "ask", (p as any).check ?? (newWait ? ((p as any).checkMinutes ? "fixed" : "steps") : undefined), (p as any).checkMinutes, n.at) : undefined;
        if (waits) setWaiting(w => sentNote(w, { thread: n.thread, to, kind: "ask", at: n.at, message: p.message, label: (p as any).label, check: chk }, live));
        return `Sent to ${to} (thread ${n.thread}${hop ? `, reply ${hop}/${MAX_HOPS}` : ""}).` +
          (!live ? " It is not running now; the message waits until it comes back." : waits ? " Its answer will arrive as a message." : "") +
          (chk ? ` Checked with your other waits on one shared tick, next ${clock(chk.next)}.` : "");
      })();
      const details = p.action === "send" && sent ? { sent } : {};
      sent = undefined;
      return { content: [{ type: "text", text }], details };
    },
  });
}
