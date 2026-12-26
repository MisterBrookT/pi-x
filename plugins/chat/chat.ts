/**
 * Session chat: Pi sessions on this Mac coordinate through files. No broker, no sockets.
 *
 *   ~/.pi/agent/chat/<name>/me.json      board entry: { name, cwd, pid, status, doing, at }
 *   ~/.pi/agent/chat/<name>/inbox/*.json  messages:    { id, from, text, at }
 *
 * - Address = session name, so a restart keeps it and queued mail waits for the name to come back.
 * - One conversation per pair of sessions (brook 11-10, "like a WeChat chat"): no threads, no kinds, no hop limit.
 *   Every message wakes the receiver like a user steer; mail that is all over a day old is only shown. Old fields (kind, thread, hop, grant) are read and ignored.
 */
import { quietly } from "../shared/host-services.ts";
import { interval, stopInterval } from "../shared/timers.ts";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { userAgent } from "../shared/phi-home.ts";

export const chatRoot = () => process.env.PHI_CHAT_DIR ?? join(userAgent(), "chat");

export type Peer = { name: string; cwd: string; pid: number; session?: string; at: number; status?: string; doing?: string;
  /** A task name brook or the session chose (news-infra), kept across restarts instead of the folder name. */
  chosen?: boolean;
  /** A subagent child: its parent's session id (PI_SUBAGENT_PARENT_SESSION). Shown as a count under the parent. */
  parent?: string;
  /** activeBoard only: live subagent children of this session. */
  workers?: number;
  /** Set on an old name after a rename: mail and lookups go to this name. */
  movedTo?: string };
export type Note = { id: string; from: string; text: string; at: number };

const alive = (pid: number) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; } };
const readJson = <T>(f: string): T | undefined => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return undefined; } };
// Backup drain when fs.watch misses an event: mail arrives within 5 s at worst.
const DRAIN_POLL_MS = 5000;
const writeAtomic = (f: string, v: unknown) => { const t = `${f}.${process.pid}.${randomUUID().slice(0, 4)}.tmp`; writeFileSync(t, JSON.stringify(v)); renameSync(t, f); };
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "pi";
/** A board name's folder under the chat root: a subagent's "tools/kaji-quota" lives in "tools+kaji-quota". */
export const dirOf = (root: string, name: string) => join(root, name.replaceAll("/", "+"));

// brook 12-15 (coordination review 2g): a session started for a task takes its task name, never the prompt's first
// words (the 40-char "worker-you-are-the-env-worker-for-the-" names) and never folder + number. Subagents show as
// "<parent>/<task-name>". A task name is at most 24 chars and does not read like a prompt.
const NAME_MAX = 24;
const PROMPTY = /^(do-the-task|you-are|you-own|you-work|your-|read-|pi-x-(?!\d+$)|worker-|scout-|reviewer-|planner-|researcher-|write-a-|urgent-|work-only-|this-is-|here-is-)/;
const FILLER = new Set("a an the and or of for to in on at by with from into is are be you your we i it this that do does task brief read write work worker scout reviewer planner researcher only own owns please urgent here full repo phi personal pi new now then first one".split(" "));
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9.]+/).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
/** Cut at a word boundary to at most NAME_MAX chars. */
const cut = (s: string) => { if (s.length <= NAME_MAX) return s; const h = s.slice(0, NAME_MAX + 1), i = h.lastIndexOf("-"); return (i > 0 ? h.slice(0, i) : s.slice(0, NAME_MAX)).replace(/-+$/, ""); };
/** Why `raw` is not a task name (too long, reads like a prompt), or undefined when it is fine. */
export function nameProblem(raw: string): string | undefined {
  const s = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (s.length > NAME_MAX) return `is over ${NAME_MAX} characters`;
  if (PROMPTY.test(s)) return "reads like a prompt";
  return undefined;
}
/**
 * The task name for a raw session name or brief: the brief's `name:` line when present, else the name itself when it
 * is short and not prompt-like, else a short slug of the task's words. `child`: a subagent's session name is
 * "<agent>: <task excerpt>", so the agent part is dropped first.
 */
function taskName(raw: string, child = false): string {
  let t = raw.trim();
  if (child) t = t.replace(/^[A-Za-z][\w-]*:\s+/, "");
  const line = /^\s*name:\s*([A-Za-z0-9._-]+)/im.exec(t)?.[1];
  if (line) return cut(slug(line));
  if (!nameProblem(t)) return slug(t);
  const s = t.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!PROMPTY.test(s)) return cut(s);
  const keep = words(t).filter((w) => !FILLER.has(w) && !/^\d+$/.test(w)).slice(0, 3).join("-");
  return cut(keep) || "task";
}
/** The board name: the task name, under the parent's board name for a subagent ("tools/kaji-quota"). */
export const boardName = (raw: string, parent?: string, child = !!parent) => {
  const t = taskName(raw, child);
  return parent ? `${parent}/${t}` : t;
};
/** The board name of a session id (live or asleep), e.g. a subagent's parent. */
export const nameOfSession = (session: string, root = chatRoot()) => entries(root).find((p) => p.session === session)?.name;

/** Every name with a board entry, live or not. A dead one keeps its inbox (mail waits). */
function entries(root: string): Array<Peer & { live: boolean }> {
  let names: string[] = [];
  try { names = readdirSync(root); } catch { return []; }
  return names.flatMap((n) => {
    const p = readJson<Peer>(join(root, n, "me.json"));
    // "gone" is written on close: a reused pid must not bring it back (brook 11-10: the board listed news-infra).
    return p?.name && !p.movedTo ? [{ ...p, live: p.status !== "gone" && alive(p.pid) }] : [];  // skips old-format entries and renamed-away names
  });
}

/** The board: live sessions only, sorted by name. */
export const board = (root = chatRoot()): Peer[] =>
  entries(root).filter((p) => p.live).map(({ live: _, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name));

/** The status the board shows for one live name, from its own file only; undefined when it is not on the board. */
export function boardStatus(name: string, root = chatRoot()): string | undefined {
  const p = readJson<Peer>(join(dirOf(root, name), "me.json"));
  return p?.name === name && !p.movedTo && p.status !== "gone" && alive(p.pid) ? p.status : undefined;
}

/** A subagent child: it has a parent, a "<parent>/<task>" name, or (joined before parent was recorded) an old "worker-…" name. */
const isChild = (p: Peer) => !!p.parent || p.name.includes("/") || /^(worker|reviewer|scout|planner)-/.test(p.name);
const ACTIVE_UNNAMED_MS = 60 * 60_000, ACTIVE_NAMED_MS = 24 * 60 * 60_000;
/**
 * The default board (brook 11-17: "Only active needed ... another command like --all"): top-level sessions only.
 * Named ones (a chosen name, learn) show when busy or active in the last day; folder-named ones (mango-2) only
 * when their entry changed in the last hour. Subagent children are not rows: `workers` counts them under the parent.
 */
export function activeBoard(root = chatRoot(), now = Date.now()): Peer[] {
  const live = board(root), tops = live.filter((p) => !isChild(p));
  const named = (p: Peer) => p.chosen || !!fixedName(p.session);
  return tops.filter((p) => named(p) ? p.status === "busy" || now - p.at < ACTIVE_NAMED_MS : now - p.at < ACTIVE_UNNAMED_MS)
    .map((p) => { const n = live.filter((c) => isChild(c) && c.parent && c.parent === p.session).length; return n ? { ...p, workers: n } : p; });
}

/**
 * The board by group (brook 12-14): each meta session with the sessions it leads (the hub's GET /api/groups parent
 * links, group id = the meta's session id), then the sessions in no group. Rows come from `rows`; a member that is not
 * there but is live in `all` still shows under its lead. A group whose lead is a member of another group (a meta under
 * the desk) comes right after that group with `depth` one more, and its lead is not listed again as a plain member.
 */
export function groupedBoard(rows: Peer[], groups: { id: string; members: string[] }[], all: Peer[] = rows): { lead?: Peer; members: Peer[]; depth: number }[] {
  const by = (id: string): Peer | undefined => rows.find((p) => p.session === id) ?? all.find((p) => p.session === id);
  const live = groups.filter((g) => by(g.id)), ids = new Set(live.map((g) => g.id));
  const owner = new Map<string, string>();
  for (const g of live) for (const m of g.members) if (m !== g.id && ids.has(m) && !owner.has(m)) owner.set(m, g.id);
  const used = new Set<string>(), out: { lead?: Peer; members: Peer[]; depth: number }[] = [], done = new Set<string>();
  const put = (g: { id: string; members: string[] }, depth: number) => {
    if (done.has(g.id) || depth > 20) return;
    done.add(g.id);
    const lead = by(g.id)!, members = g.members.filter((m) => m !== g.id && !ids.has(m)).map(by).filter((p): p is Peer => !!p);
    out.push({ lead, members, depth });
    for (const p of [lead, ...members]) if (p?.session) used.add(p.session);
    for (const sub of live) if (owner.get(sub.id) === g.id) put(sub, depth + 1);
  };
  for (const g of live) if (!owner.has(g.id) || !ids.has(owner.get(g.id)!)) put(g, 0);
  for (const g of live) put(g, 0);  // a loop of leads: still listed once
  const rest = rows.filter((p) => !p.session || !used.has(p.session));
  return rest.length ? [...out, { members: rest, depth: 0 }] : out;
}

/** The fixed name of brook's learn session, "learn" (11-15; no 4u session since 12-14). Any prefix: running ones kept the
 *  old project prefix in their ids after the rename (12-06: the board showed "me", "me-3"). */
export const fixedName = (sessionId?: string) => /^[a-z]+-learn$/.test(sessionId ?? "") ? "learn" : undefined;
/** The board name base of a session without a name: its folder name, or its fixed name. */
export const nameBase = (cwd: string, sessionId?: string) => fixedName(sessionId) ?? (cwd.split("/").filter(Boolean).pop() || "pi");

/** Pick a free name for a new session: base, base-2, ... (a dead holder's name can be taken over, with its mail). */
export function claimName(base: string, pid: number, root = chatRoot(), session?: string): string {
  const b = base.includes("/") ? base : slug(base);  // a subagent's "<parent>/<task>" is already a board name
  const all = entries(root), taken = new Map(all.map((p) => [p.name, p]));
  // The same Pi session gets its old name back (so a rename like mango -> mango-1 sticks across restarts).
  // Only if it is still in this folder's family: old task-title names (polish-kaji-…) are replaced by the folder name.
  const mine = session && all.find((p) => p.session === session && (!p.live || p.pid === pid));
  if (mine && mine.chosen) return mine.name;
  if (mine && (mine.name === b || new RegExp(`^${b.replace(/[.]/g, "\\.")}-\\d+$`).test(mine.name))) return mine.name;
  // Once a family is numbered (mango-1, mango-2), new members are numbered too: no bare "mango".
  const numbered = taken.has(`${b}-1`);
  for (let i = 1; ; i++) {
    const n = i === 1 && !numbered ? b : `${b}-${i}`;
    const p = taken.get(n);
    if (!p || !p.live || p.pid === pid) return n;
  }
}

const edits = (a: string, b: string) => {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { let prev = d[0]; d[0] = i; for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; } }
  return d[b.length];
};
/** Live sessions whose names look like `to`, for the error on a name nobody holds. */
function similar(to: string, all: Array<Peer & { live: boolean }>, self?: string): string {
  const live = all.filter((p) => p.live && p.name !== self && !isChild(p)).map((p) => p.name);
  const near = live.filter((n) => n.includes(to) || to.includes(n) || n.slice(0, 3) === to.slice(0, 3) || edits(n, to) <= 2);
  return near.length ? `Live sessions with similar names: ${near.join(", ")}.` : `Live sessions: ${live.join(", ") || "none"}.`;
}

/**
 * Resolve a target by exact name or a unique prefix (brook 12-06: mail to "4u" and an old project name was lost silently).
 * - A live session: its name. An old name forwards only to the live session that took it over (rename, same session id).
 * - Asleep (a top-level session not running now): its name; mail waits in its inbox until it comes back.
 * - Unknown, or a finished subagent worker: an error naming live sessions with similar names.
 */
export function find(to: string, root = chatRoot(), self?: string): string | { error: string } {
  const all = entries(root), key = to.toLowerCase();
  const byName = new Map(all.map((p) => [p.name, p]));
  const resolve = (name: string) => {
    const p = byName.get(forward(name, root));
    if (!p || p.live || !p.session) return p;
    return all.find((x) => x.live && x.session === p.session) ?? p;  // renamed: the live holder of the same session
  };
  const usable = (p?: Peer & { live: boolean }) => !!p && (p.live || !isChild(p));
  const none = () => ({ error: `No live session named "${to}". ${similar(key, all, self)}` });
  if (byName.has(key) || forward(key, root) !== key) {
    const p = resolve(key);
    if (!usable(p)) return none();
    return p!.name === self ? { error: `"${to}" is you (${self})` } : p!.name;
  }
  const hits = [...new Set(all.filter((p) => p.name.startsWith(key)).map((p) => resolve(p.name)).filter(usable).map((p) => p!.name))].filter((n) => n !== self);
  const live = hits.filter((n) => byName.get(n)?.live);
  if (live.length === 1) return live[0];
  if (hits.length === 1) return hits[0];
  return hits.length ? { error: `"${to}" matches ${hits.join(", ")}` } : none();
}

/** Is this name a running session (mail is delivered now) or asleep (mail waits)? */
export const peerByName = (name: string, root = chatRoot()): Peer | undefined => entries(root).find(p => p.name === name);
export const isLive = (name: string, root = chatRoot()) => entries(root).some((p) => p.name === name && p.live);

/** @public used by tests via jiti */
export function forward(name: string, root = chatRoot()): string {
  for (let i = 0, n = name; i < 5; i++) { const m = readJson<Peer>(join(dirOf(root, n), "me.json"))?.movedTo; if (!m) return n; n = m; }
  return name;
}

/** Can this session take the name? Free, dead, an alias of itself, or already its own. */
export function nameFree(name: string, session: string | undefined, root = chatRoot()): boolean {
  const p = readJson<Peer>(join(dirOf(root, name), "me.json"));
  if (!p) return true;
  if (p.movedTo) return true;
  return p.session === session || !alive(p.pid);
}

let sent = 0;
export function send(from: string, to: string, text: string, root = chatRoot()): Note {
  to = forward(to, root);
  const note: Note = { id: randomUUID().slice(0, 8), from, text, at: Date.now() };
  const dir = join(dirOf(root, to), "inbox");
  mkdirSync(dir, { recursive: true });
  logLine(root, note, to);
  // The inbox is read in file-name order: two notes sent in the same millisecond keep their order by the counter.
  writeAtomic(join(dir, `${note.at}-${String(sent = (sent + 1) % 1e6).padStart(6, "0")}-${note.id}.json`), { ...note, logged: true });
  return note;
}

/** One shared transcript of every message (~/.pi/agent/chat/log.md), so brook can read all session talk in one place. */
const logPath = (root = chatRoot()) => join(root, "log.md");
function logLine(root: string, n: Note, to: string) {
  try { appendFileSync(logPath(root), `\n### ${new Date(n.at).toLocaleString("sv-SE")}, ${n.from} → ${to}\n\n${n.text}\n`); } catch {}
}

/** Join under a name: publish the board entry, deliver queued and new mail. */
/** `onNote` gets each message and all the mail that was read with it. */
export function join_(me: Peer, onNote: (n: Note, mail: Note[]) => void, root = chatRoot()) {
  const dir = dirOf(root, me.name), inbox = join(dir, "inbox");
  const publish = () => { mkdirSync(inbox, { recursive: true }); writeAtomic(join(dir, "me.json"), { ...me, at: Date.now() }); };
  publish();
  // This session was on the board under another name (/name, or a long folder name that is cut at the next start): that
  // name forwards from now on, and mail waiting under it moves here. A live process that holds it keeps it.
  for (const p of me.session ? entries(root) : []) if (p.session === me.session && p.name !== me.name && (!p.live || p.pid === me.pid)) {
    writeAtomic(join(dirOf(root, p.name), "me.json"), { name: p.name, cwd: p.cwd, pid: 0, session: p.session, at: Date.now(), status: "gone", movedTo: me.name });
    const old = join(dirOf(root, p.name), "inbox");
    try { for (const f of readdirSync(old)) renameSync(join(old, f), join(inbox, f)); } catch {}
  }
  const drain = () => {
    let fs: string[] = [];
    try { fs = readdirSync(inbox).filter((f) => f.endsWith(".json")).sort(); } catch { return; }
    const read = fs.map(f => ({ f, n: readJson<Note>(join(inbox, f)) })), mail = read.flatMap(x => x.n ?? []);
    for (const { f, n } of read) {
      if (!n) { rmSync(join(inbox, f), { force: true }); continue; }
      // Receiver-side backstop: a sender on older code may not have logged it.
      if (!(n as Note & { logged?: boolean }).logged) logLine(root, n, me.name);
      // The file goes last: onNote has kept the message by then (shared/kept.ts), and drops one it already has.
      onNote({ id: n.id, from: n.from, text: n.text, at: n.at }, mail);
      rmSync(join(inbox, f), { force: true });
    }
  };
  let w: FSWatcher | undefined;
  try { w = watch(inbox, quietly(() => drain())); w.unref?.(); } catch {}
  const pollName = `chat-drain:${inbox}`;  // per inbox: a shared name let a second room cancel the first one's poll
  interval(pollName, drain, DRAIN_POLL_MS);  // fs.watch can miss events
  drain();
  return {
    update(patch: Partial<Peer>) { Object.assign(me, patch); publish(); },
    /** Take a new name: the old one forwards (mail, lookups), and mail waiting under it moves along. Returns the new room. */
    rename(name: string) {
      w?.close(); stopInterval(pollName);
      const oldDir = dir, oldInbox = inbox;
      const next = join_({ ...me, name, chosen: true }, onNote, root);
      writeAtomic(join(oldDir, "me.json"), { name: me.name, cwd: me.cwd, pid: 0, session: me.session, at: Date.now(), status: "gone", movedTo: name });
      try { for (const f of readdirSync(oldInbox)) renameSync(join(oldInbox, f), join(dirOf(root, name), "inbox", f)); } catch {}
      return next;
    },
    // A reload keeps this process alive; stop old listeners without marking the session gone.
    pause() { w?.close(); stopInterval(pollName); },
    // Leave the board but keep the inbox: mail sent while we are gone waits for the name.
    close() { this.pause(); writeAtomic(join(dir, "me.json"), { ...me, pid: 0, status: "gone", at: Date.now() }); },
  };
}
