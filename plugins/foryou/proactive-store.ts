import { emit as emitState, mirror } from "../../state/index.ts";
import { clearLive } from "./live-strip.ts";
// The one list, with IO. Every view (Mac 4u list, iPhone via the Remote hub)
// reads and changes items only through here, so they always agree.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { appendInbox } from "./inbox-log.ts";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addNote, isOpen, needsYou, parseInbox, paths, pendingItems, publicItem as basePublic, type Item } from "./proactive.ts";
import { autoLaunchAllowed } from "../core/launch-guard.ts";
import { launchPi, type RemoteMode } from "../core/launch.ts";
import { relayConfigPath } from "../core/hub-paths.ts";
import { recentAutoClosed } from "../core/auto-close.ts";
import { readStatus } from "./session-status.ts";
import { listCards, memoryDir, readForYouRules } from "./proactive-memory.ts";

export function readPending(dir?: string): Item[] {
	const { inbox } = paths(dir);
	return existsSync(inbox) ? pendingItems(readFileSync(inbox, "utf8")) : [];
}

// The hub rebuilds the 4u view many times a minute; re-reading and re-parsing the 1.5 MB inbox each time kept the hub
// session busy (brook 11-03, loud fan). Parse once per file version (size + mtime); callers get fresh item copies.
let inboxCache: { path: string; key: string; items: Item[] } | undefined;
const readAll = (dir?: string): Item[] => {
	const { inbox } = paths(dir);
	let st; try { st = statSync(inbox); } catch { return []; }
	const key = `${st.size}:${st.mtimeMs}:${st.ino}`;
	if (inboxCache?.path !== inbox || inboxCache.key !== key) inboxCache = { path: inbox, key, items: parseInbox(readFileSync(inbox, "utf8")) };
	return inboxCache.items.map(i => ({ ...i }));
};

/** Every open loop, needs-you first then newest: what "@" in Pi offers. */
export function readOpen(dir?: string, now = Date.now()): Item[] {
	const all = readAll(dir).filter(isOpen).reverse();
	return [...all.filter(i => needsYou(i, now)), ...all.filter(i => !needsYou(i, now))];
}

/**
 * What the phone's 4u page shows: loops that need brook; loops Pi is on; what closed in the last day; how many sources are watched.
 */
/**
 * The loop's latest word, for its one comment: the owner session's status line (status.json) when it is newer
 * than the loop's last note, else that note. So a card says where the work stands now, not an old note.
 */
export function latestWord(i: Item, status: { session: string; name?: string; at: string; line: string }[]): { text: string; at: string; by: string } | undefined {
	const notes = String(i.note ?? "").split("\n").filter(Boolean), last = notes.at(-1);
	const m = last?.match(/^- (\d{4}-\d{2}-\d{2}): (.*)$/);
	const note = last ? { text: (m ? m[2] : last.replace(/^- /, "")).replace(/^\d\d-\d\d:?\s+/, ""), at: m ? `${m[1]}T00:00:00Z` : "", by: "note" } : undefined;
	const s = i.session ? status.find(x => x.session === i.session) : undefined;
	const live = s?.line ? { text: s.line, at: s.at, by: s.name || "session" } : undefined;
	// A draft written after the last step is what brook needs to see: it is the newest comment.
	if (i.prepared && i.preparedAt && i.status === "pending" && [live?.at, note?.at].every(t => !t || Date.parse(i.preparedAt!) >= Date.parse(t))) return { text: i.prepared, at: i.preparedAt, by: "prepared" };
	if (live && (!note || Date.parse(live.at) >= Date.parse(note.at || "0"))) return live;
	return note ?? (i.prepared ? { text: i.prepared, at: "", by: "prepared" } : undefined);
}

/** One comment on a loop's post page: who said it, when, what. Kinds: source (the original message), prepared (Pi's draft), note, status (owner session's line), you (brook's own move). */
export interface ThreadEntry { by: string; at: string; text: string; kind: "source" | "prepared" | "note" | "status" | "you" }

/**
 * A loop's whole history as one comment list, oldest first, built from what the inbox already keeps: the source
 * message, the draft, each dated note, the owner session's status line, and brook's own answers and closing move.
 * Shared by the phone post page and the Mac. Capped (30 entries, 600 chars each) to keep the payload small.
 */
export function loopThread(i: Item, status: { session: string; name?: string; at: string; line: string }[] = []): ThreadEntry[] {
	const clip = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 600);
	const sender = i.who?.name || (/^[^:]+:\s*(.{1,40})$/.exec(i.source ?? "") ?? [])[1] || i.source || "Source";
	const start = Date.parse(i.at) || 0, iso = (t: number) => new Date(t).toISOString();
	const out: ThreadEntry[] = [];
	const source = clip([i.why, i.howToRead && !/^[\w-]+-cli\b|^lark-cli|^Feishu meeting/i.test(i.howToRead) ? i.howToRead : ""].filter(Boolean).join(" "));
	if (source) out.push({ by: sender, at: i.at, text: source, kind: "source" });
	if (i.prepared) out.push({ by: "Pi", at: i.preparedAt || i.at, text: i.preparedAt ? i.prepared.trim().slice(0, 4000) : clip(i.prepared), kind: "prepared" });
	for (const raw of String(i.note ?? "").split("\n")) {
		const m = raw.match(/^- (\d{4}-\d{2}-\d{2}): (.*)$/), body = (m ? m[2] : raw.replace(/^- /, "")).trim();
		if (!body || /^Prepared: /.test(body) || /^ongoing$/i.test(body)) continue;
		const at = iso(Math.max(start, m ? Date.parse(`${m[1]}T00:00:00Z`) : start));
		const you = body.match(/^brook (?:said|chose|tapped|asked|replied):?\s*(.*)$/i), who = body.match(/^([\w.-]{1,30}): (.+)$/);
		if (you) out.push({ by: "You", at, text: clip(you[1] || body), kind: "you" });
		else if (who && !/^(Finished|Reminder|Step done|Same card|Handled with)$/i.test(who[1])) out.push({ by: who[1], at, text: clip(who[2]), kind: "note" });
		else out.push({ by: "Pi", at, text: clip(body), kind: "note" });
	}
	const s = i.session ? status.find(x => x.session === i.session) : undefined;
	if (s?.line && !out.some(e => e.text === clip(s.line))) out.push({ by: s.name || "Session", at: s.at, text: clip(s.line), kind: "status" });
	const a = i.suggest?.answer;
	if (a) out.push({ by: "You", at: i.suggest!.answeredAt || i.suggest!.at, text: clip(a === "else" ? i.suggest!.text || "Replied" : { do: "Do it", discuss: "Discuss", no: "No", notnow: "Not now" }[a]), kind: "you" });
	const closed = { done: "Done", dismissed: "Removed" }[i.status as string];
	if (closed && i.at_status) out.push({ by: "You", at: i.at_status, text: closed, kind: "you" });
	// A repeated tap ("Do it" three times) is one comment.
	for (let k = out.length - 1; k > 0; k--) if (out[k].kind === "you" && out.slice(0, k).some(e => e.kind === "you" && e.text === out[k].text)) out.splice(k, 1);
	const sorted = out.map((e, n) => [e, n] as const).sort(([x, n], [y, k]) => (Date.parse(x.at) || 0) - (Date.parse(y.at) || 0) || n - k).map(([e]) => e);
	return sorted.length > 30 ? [sorted[0], ...sorted.slice(-29)] : sorted;
}

/**
 * Every open loop, ungrouped: needs-you first (oldest first), then the ones a session is on.
 * The single source for the strip and the line cards, so their totals always match.
 */
export function openLoops(dir?: string, now = Date.now()): { id: string; title: string; line?: string; status: string; you: boolean; at: string; session?: string }[] {
	const open = readAll(dir).filter(isOpen);
	// Needs brook first, then the rest; each oldest first (brook 11-06).
	const oldest = (a: Item, b: Item) => Date.parse(a.at) - Date.parse(b.at);
	const you = open.filter(i => needsYou(i, now)).sort(oldest);
	const onit = open.filter(i => !needsYou(i, now)).sort(oldest);
	return [...you, ...onit].map(i => ({ id: i.id, title: i.title, ...(i.line ? { line: i.line } : {}), status: i.status, you: needsYou(i, now), at: i.at, ...(i.session ? { session: i.session } : {}) }));
}

export function forYouView(dir?: string, now = Date.now()) {
	const P = paths(dir);
	const all = readAll(dir);
	const status = readStatus(dir);
	const publicItem = (i: Item) => { const w = latestWord(i, status); return { ...basePublic(i), ...(w ? { latest: w } : {}), thread: loopThread(i, status) }; };
	const newest = (a: Item, b: Item) => Date.parse(b.at) - Date.parse(a.at);
	const handled = all.filter(i => !isOpen(i) && now - Date.parse(i.at_status ?? i.at) < 86_400_000).reverse().slice(0, 20);
	const onit = all.filter(i => i.status === "onit");
	let watching = 0, problems: { text: string; since: string }[] = [];
	try { problems = JSON.parse(readFileSync(P.health, "utf8")).problems ?? []; } catch {}
	try { watching = JSON.parse(readFileSync(P.config, "utf8")).sources?.length ?? 0; } catch {}
	return {
		pending: all.filter(i => needsYou(i, now)).sort(newest).map(publicItem),
		onit: onit.sort(newest).map(publicItem),
		handled: handled.map(publicItem),
		openLoops: openLoops(dir, now),
		watching,
		problems,
		autoClosed: recentAutoClosed(join(paths(dir).dir, "autoclosed.jsonl"), now).map(({ id, name, summary, at }) => ({ id, name, summary, at })),
	};
}

// A loop changing state (done, dropped, routed, answered…) means its chat was handled: its live-strip row goes.
/** Mirror a loop change into the one event log (statekit, kind=loop). Status, line or note; other edits are not events.
 *  Skipped under tests that set no STATE_EVENTS root of their own, so the real log only gets real loops. */
export function loopEvent(line: Record<string, unknown>, event?: "created"): void {
	if (typeof line.id !== "string" || (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS)) return;
	const ev = event ?? (typeof line.status === "string" ? "status" : typeof line.line === "string" ? "line" : typeof line.note === "string" ? "note" : undefined);
	if (!ev) return;
	const f: Record<string, unknown> = {};
	for (const k of ["status", "line", "title", "closedWhy"]) if (line[k] !== undefined) f[k] = line[k];
	try { emitState("loop", line.id, ev, { source: "foryou", fields: f }); } catch { /* the inbox is the record; the log is a mirror */ }
}
const write = (dir: string | undefined, line: Record<string, unknown>) => {
	appendInbox({ ...line, at_status: new Date().toISOString() }, dir);
	loopEvent(line);
	const key = readAll(dir).find(i => i.id === line.id)?.sourceKey;
	if (key) clearLive(key, dir);
};

/** ✕: drop a loop for good. Works on any open loop. */
export function dismissItem(id: string, dir?: string): boolean {
	if (!readAll(dir).some(i => i.id === id && isOpen(i))) return false;
	write(dir, { id, status: "dismissed" });
	return true;
}

/** Undo a drop: a dismissed loop comes back as pending (the inbox is append-only, so nothing was erased). */
export function restoreItem(id: string, dir?: string): boolean {
	if (!readAll(dir).some(i => i.id === id && i.status === "dismissed")) return false;
	write(dir, { id, status: "pending" });
	return true;
}

/**
 * A Pi session takes a loop ("@" in Pi, or Do it): the loop is "on it", not done. It closes when
 * the chat shows it is finished (the judge closes it) or brook drops it.
 */
export function takeItem(id: string, session: string, dir?: string, cwd?: string): Item | undefined {
	const it = readAll(dir).find(i => i.id === id && isOpen(i));
	if (!it) return undefined;
	write(dir, { id, status: "onit", session, ...(cwd ? { sessionCwd: cwd } : {}) });
	return it;
}

/** The coordinator: one Pi session that sees every loop, does small ones itself, and hands big ones to work sessions. */
export const forYouSession = { id: "pix-foryou", name: "4u", model: "openai-codex/gpt-6.1-sol" };

/** Where the coordinator runs: ~/4u, whose AGENTS.md holds its rules (brook 11-08). It reaches projects by path. */
export const forYouFolder = (home = homedir()) => join(home, "4u");
const RULES_FILE = "AGENTS" + ".md";

/**
 * Before launching the coordinator in ~/4u: copy its Pi session file over from the old home-folder session dir
 * (Pi finds a session by id only in the cwd's dir), so 4u keeps 4u's history. Runs only when no 4u copy exists;
 * the old file is renamed *.moved-to-4u, not deleted.
 */
export function moveForYouSession(home = homedir(), agentDir = join(home, ".pi", "agent")): string | undefined {
	const enc = (cwd: string) => join(agentDir, "sessions", `--${cwd.replace(/^\//, "").replace(/[\/:]/g, "-")}--`);
	const from = enc(home), to = enc(forYouFolder(home));
	const mine = (d: string) => { try { return readdirSync(d).filter(f => f.endsWith(`_${forYouSession.id}.jsonl`)); } catch { return []; } };
	if (mine(to).length || !mine(from).length) return undefined;
	mkdirSync(to, { recursive: true }); mkdirSync(forYouFolder(home), { recursive: true });
	for (const f of mine(from)) {
		const text = readFileSync(join(from, f), "utf8"), nl = text.indexOf("\n");
		const head = JSON.parse(nl < 0 ? text : text.slice(0, nl));
		writeFileSync(join(to, f), JSON.stringify({ ...head, cwd: forYouFolder(home) }) + (nl < 0 ? "" : text.slice(nl)));
		renameSync(join(from, f), join(from, `${f}.moved-to-4u`));
	}
	return to;
}

/** A Pi session connected to Remote, as the hub knows it. */
export interface LiveSession { id: string; name: string; cwd: string; busy?: boolean; /** Its open question (hub). */ asks?: string }

export const expandHome = (p: string, home = homedir()) => resolve(p.replace(/^~(?=\/|$)/, home));
/** Start (or resume) the 4u session with a prompt, when it is not open. */
export async function startForYou(prompt: string, options: { mode?: RemoteMode; launch?: typeof launchPi; home?: string; allowed?: (id: string) => boolean } = {}) {
	// Automatic: at most once per cooldown, and after a boot only if 4u was registered before it.
	if (!(options.allowed ?? autoLaunchAllowed)(forYouSession.id)) throw new Error("auto-launch held by launch guard");
	const mode = options.mode ?? (existsSync(relayConfigPath) ? "relay" : "tailnet");
	if (!options.launch) moveForYouSession();
	await (options.launch ?? launchPi)(forYouFolder(options.home), mode, { prompt, sessionId: forYouSession.id, name: forYouSession.name, model: forYouSession.model, focus: false });
}

/**
 * What the coordinator ("4u" session) knows at the start of each turn, rebuilt from files,
 * so its own chat can stay short: memory (projects and folders), every open loop with its brief,
 * and the Pi sessions open right now. Work stays in per-loop sessions; this is the map.
 */
/** The injected prompt split by "##"/"###" heading, with a rough token size (chars/4 Latin, 1/char CJK). */
export function contextSections(prompt: string): { title: string; tokens: number; text: string }[] {
	const tok = (s: string) => Math.round((s.match(/[\u3000-\u9fff]/g)?.length ?? 0) + s.replace(/[\u3000-\u9fff]/g, "").length / 4);
	return prompt.split(/\n(?=#{2,3} )/).map(s => s.trim()).filter(Boolean).map(s => ({ title: s.match(/^#{2,3} (.+)/)?.[1] ?? "(top)", tokens: tok(s), text: s.slice(0, 4000) }));
}

/** One line from a turn's last reply: its first sentence or line, plain. */
export const turnStatus = (text: string) => text.replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?。！？])\s/)[0].slice(0, 200);

/**
 * Tracking without asking the agent: when a session that owns open loops ends a turn, each loop gets a short note
 * of where it stands, and its line records this session as owner with the same status. Returns the loop ids touched.
 */
export function trackTurn(session: { id: string; name?: string; cwd?: string }, lastText: string, dir?: string, now = new Date()): string[] {
	const status = turnStatus(lastText);
	if (!status) return [];
	logActivity({ at: now.toISOString(), session: session.name ?? session.id, ...(session.cwd ? { cwd: session.cwd } : {}), did: status }, dir);
	mirror("session", session.id, "did", { did: status, name: session.name ?? null, cwd: session.cwd ?? null, at: now.toISOString() }, "foryou");
	const mine = readAll(dir).filter(i => i.session === session.id && i.status === "onit");
	for (const i of mine) {
		const last = i.note?.split("\n").at(-1) ?? "";
		if (!last.endsWith(status)) write(dir, { id: i.id, note: addNote(i.note, `${session.name ?? "session"}: ${status}`, now) });
	}
	return mine.map(i => i.id);
}


/** The notebook's activity page: what every session did lately (one line per turn end), newest last; kept to 500 lines. */
export const activityFile = (dir?: string) => join(paths(dir).dir, "activity.jsonl");
export function logActivity(e: { at: string; session: string; cwd?: string; did: string }, dir?: string): void {
	const f = activityFile(dir);
	const old = existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
	writeFileSync(f, [...old.slice(-499), JSON.stringify(e)].join("\n") + "\n");
}

/**
 * The 4u system prompt (brook 11-10): 4u-prompt.md + 4u.md (hub) + people one-liners, nothing else. No live items,
 * lines or card state: 4u reads them with foryou list. SKILL.md is a skill and loads when needed (prompt audit item 7).
 */
export const PROMPT_FILE = fileURLToPath(new URL("./4u-prompt.md", import.meta.url));
export function coordinatorContext(dir?: string): string {
	const P = paths(dir);
	const people = listCards(P.dir).map(c => `- ${c.name.slice("people/".length)}: ${c.text.split("\n").find(l => /^[-*] /.test(l.trim()))?.replace(/^\s*[-*]\s*/, "").slice(0, 120) ?? ""}`).join("\n");
	return [readFileSync(PROMPT_FILE, "utf8").trim(), readForYouRules(P.dir).trim(), people ? `## People (details in ${memoryDir(P.dir)}/people.md)\n${people}` : ""].filter(Boolean).join("\n\n");
}
