import { emit as emitState, mirror } from "../../state/index.ts";
// The one list, with IO. Every view (Mac 4u list, iPhone via the Remote hub)
// reads and changes items only through here, so they always agree.
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { allItems, closeItem, lastProblems, reopenItem, setNote, setOwner, type DbItem } from "./db.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addNote, isOpen, needsYou, paths, publicItem as basePublic, type Item } from "./proactive.ts";
import { autoLaunchAllowed } from "../core/launch-guard.ts";
import { launchPi, type RemoteMode } from "../core/launch.ts";
import { relayConfigPath } from "../core/hub-paths.ts";
import { readForYouRules } from "./proactive-memory.ts";
import { modelFor } from "../core/models.ts";

export function readPending(dir?: string): Item[] {
	return readAll(dir).filter(i => needsYou(i)).reverse();
}

// brook 11-20: the one list is foryou.db items (db.ts); this maps a row to the old Item shape the views use.
// Open with an owner session = "onit"; open = "pending"; closed = "done" (or "dismissed" when brook removed it).
export const asItem = (r: DbItem): Item => ({ ...(r.extra ?? {}), id: r.id, at: r.created, title: r.title, why: r.why ?? "", action: r.action ?? "", refs: r.refs, source: r.source, sourceKey: r.source_key, howToRead: r.how_to_read ?? "",
	status: r.status === "open" ? (r.owner ? "onit" : "pending") : /brook|removed|drop/i.test(r.closed_why) ? "dismissed" : "done",
	...(r.closed ? { at_status: r.closed } : r.updated ? { at_status: r.updated } : {}), ...(r.owner ? { session: r.owner } : {}), ...(r.owner_cwd ? { sessionCwd: r.owner_cwd } : {}),
	...(r.note ? { note: r.note } : {}), ...(r.draft ? { prepared: r.draft } : {}), ...(r.prepared_at ? { preparedAt: r.prepared_at } : {}), ...(r.who ? { who: { name: r.who } } : {}), ...(r.closed_why ? { closedWhy: r.closed_why } : {}) } as Item);
const readAll = (dir?: string): Item[] => allItems(dir).map(asItem);

/** Every open loop, needs-you first then newest: what "@" in Pi offers. */
export function readOpen(dir?: string, now = Date.now()): Item[] {
	const all = readAll(dir).filter(isOpen).reverse();
	return [...all.filter(i => needsYou(i, now)), ...all.filter(i => !needsYou(i, now))];
}

/**
 * What the phone's 4u page shows: loops that need brook; loops Pi is on; what closed in the last day; how many sources are watched.
 */
/**
 * The loop's latest word, for its one comment: a fresh draft, else the loop's last note.
 */
export function latestWord(i: Item): { text: string; at: string; by: string } | undefined {
	const notes = String(i.note ?? "").split("\n").filter(Boolean), last = notes.at(-1);
	const m = last?.match(/^- (\d{4}-\d{2}-\d{2}): (.*)$/);
	const note = last ? { text: (m ? m[2] : last.replace(/^- /, "")).replace(/^\d\d-\d\d:?\s+/, ""), at: m ? `${m[1]}T00:00:00Z` : "", by: "note" } : undefined;
	// A draft written after the last step is what brook needs to see: it is the newest comment.
	if (i.prepared && i.preparedAt && i.status === "pending" && [note?.at].every(t => !t || Date.parse(i.preparedAt!) >= Date.parse(t))) return { text: i.prepared, at: i.preparedAt, by: "prepared" };
	return note ?? (i.prepared ? { text: i.prepared, at: "", by: "prepared" } : undefined);
}

/** One comment on a loop's post page: who said it, when, what. Kinds: source (the original message), prepared (Pi's draft), note, you (brook's own move). */
export interface ThreadEntry { by: string; at: string; text: string; kind: "source" | "prepared" | "note" | "you" }

/**
 * A loop's whole history as one comment list, oldest first, built from what the inbox already keeps: the source
 * message, the draft, each dated note, and brook's own answers and closing move.
 * Shared by the phone post page and the Mac. Capped (30 entries, 600 chars each) to keep the payload small.
 */
export function loopThread(i: Item): ThreadEntry[] {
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
	const publicItem = (i: Item) => { const w = latestWord(i); return { ...basePublic(i), ...(w ? { latest: w } : {}), thread: loopThread(i) }; };
	const newest = (a: Item, b: Item) => Date.parse(b.at) - Date.parse(a.at);
	const handled = all.filter(i => !isOpen(i) && now - Date.parse(i.at_status ?? i.at) < 86_400_000).reverse().slice(0, 20);
	const onit = all.filter(i => i.status === "onit");
	let watching = 0; const problems = lastProblems(dir);
	try { watching = JSON.parse(readFileSync(P.config, "utf8")).sources?.length ?? 0; } catch {}
	return {
		pending: all.filter(i => needsYou(i, now)).sort(newest).map(publicItem),
		onit: onit.sort(newest).map(publicItem),
		handled: handled.map(publicItem),
		openLoops: openLoops(dir, now),
		watching,
		problems,
	};
}

// A loop changing state (done, dropped, routed, answered…) means its chat was handled: its live-strip row goes.
/** Mirror a loop change into the one event log (state/, kind=loop). Status, line or note; other edits are not events.
 *  Skipped under tests that set no STATE_EVENTS root of their own, so the real log only gets real loops. */
export function loopEvent(line: Record<string, unknown>, event?: "created"): void {
	if (typeof line.id !== "string" || (process.env.NODE_TEST_CONTEXT && !process.env.STATE_EVENTS)) return;
	const ev = event ?? (typeof line.status === "string" ? "status" : typeof line.line === "string" ? "line" : typeof line.note === "string" ? "note" : undefined);
	if (!ev) return;
	const f: Record<string, unknown> = {};
	for (const k of ["status", "line", "title", "closedWhy"]) if (line[k] !== undefined) f[k] = line[k];
	try { emitState("loop", line.id, ev, { source: "foryou", fields: f }); } catch { /* the inbox is the record; the log is a mirror */ }
}
/** ✕: drop a loop for good. Works on any open loop. */
export function dismissItem(id: string, dir?: string): boolean {
	if (!closeItem(id, "brook removed", dir)) return false;
	loopEvent({ id, status: "dismissed" });
	return true;
}

/** Undo a drop. */
export function restoreItem(id: string, dir?: string): boolean {
	if (!reopenItem(id, dir)) return false;
	loopEvent({ id, status: "pending" });
	return true;
}

/**
 * A Pi session takes a loop ("@" in Pi, or Do it): the loop is "on it", not done. It closes when
 * the chat shows it is finished (the judge closes it) or brook drops it.
 */
export function takeItem(id: string, session: string, dir?: string, cwd?: string): Item | undefined {
	const it = readAll(dir).find(i => i.id === id && isOpen(i));
	if (!it) return undefined;
	setOwner(id, session, cwd ?? "", dir); loopEvent({ id, status: "onit" });
	return it;
}

/** The coordinator: one Pi session that sees every loop, does small ones itself, and hands big ones to work sessions. */
export const forYouSession = { id: "pix-foryou", name: "4u", get model() { return modelFor("4u"); } };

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

/** Lines of a file read in chunks: a session file can pass V8's 512 MB string limit. */
function* fileLines(file: string): Generator<string> {
	const fd = openSync(file, "r"), buf = Buffer.alloc(1 << 20);
	let rest = "";
	try {
		for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) {
			const parts = (rest + buf.toString("utf8", 0, n)).split("\n");
			rest = parts.pop() ?? "";
			yield* parts;
		}
		if (rest) yield rest;
	} finally { closeSync(fd); }
}

/** 4u's session file cap (brook 12-03, 4u 03334d2b): Pi holds every entry in memory; a 539 MB file cost 744 MB RSS. */
export const FORYOU_SESSION_CAP = 20e6;

/**
 * Cut a session file over `cap` bytes to what the model still sees: the header, then everything from the last
 * compaction's first kept entry on (that entry becomes the root). Assumes one linear branch, as 4u's is.
 * Returns true when the file was cut.
 */
/** The id of the last compaction's first kept entry, or undefined. */
function lastKeptId(file: string): string | undefined {
	let id: string | undefined;
	for (const line of fileLines(file)) {
		if (!line.includes('"type":"compaction"')) continue;
		try { const e = JSON.parse(line); if (e.type === "compaction") id = e.firstKeptEntryId; } catch { /* skip */ }
	}
	return id;
}

/** Write the header and the entries from `keepFrom` on (it becomes the root) to `out`; false if never found. */
function writeTail(file: string, keepFrom: string, out: string): boolean {
	const fd = openSync(out, "w");
	let keeping = false, header = true;
	try {
		for (const line of fileLines(file)) {
			if (!line.trim()) continue;
			if (header || keeping) { writeSync(fd, line + "\n"); header = false; continue; }
			if (!line.includes(`"id":"${keepFrom}"`)) continue;
			const e = JSON.parse(line);
			if (e.id !== keepFrom) continue;
			keeping = true;
			writeSync(fd, JSON.stringify({ ...e, parentId: null }) + "\n");
		}
	} finally { closeSync(fd); }
	return keeping;
}

export function trimForYouSession(file: string, cap = FORYOU_SESSION_CAP): boolean {
	try { if (statSync(file).size <= cap) return false; } catch { return false; }
	const keepFrom = lastKeptId(file);
	if (!keepFrom) return false;
	const tmp = `${file}.trim`;
	if (!writeTail(file, keepFrom, tmp)) { unlinkSync(tmp); return false; }
	renameSync(tmp, file);
	return true;
}

/** Where 4u's session file can live: ~/4u's session dir, or the home dir's (older launches). */
const forYouSessionDirs = (home = homedir()) => [forYouFolder(home), home].map(cwd => join(home, ".pi", "agent", "sessions", `--${cwd.replace(/^\//, "").replace(/[\/:]/g, "-")}--`));
const readdirSafe = (d: string) => { try { return readdirSync(d); } catch { return []; } };

/** A Pi session connected to Remote, as the hub knows it. */
export interface LiveSession { id: string; name: string; cwd: string; busy?: boolean; /** Its open question (hub). */ asks?: string }

/** Start (or resume) the 4u session with a prompt, when it is not open. */
export async function startForYou(prompt: string, options: { mode?: RemoteMode; launch?: typeof launchPi; home?: string; allowed?: (id: string) => boolean } = {}) {
	// Automatic: at most once per cooldown, and after a boot only if 4u was registered before it.
	if (!(options.allowed ?? autoLaunchAllowed)(forYouSession.id)) throw new Error("auto-launch held by launch guard");
	const mode = options.mode ?? (existsSync(relayConfigPath) ? "relay" : "tailnet");
	if (!options.launch) { moveForYouSession(); for (const dir of forYouSessionDirs()) for (const f of readdirSafe(dir)) if (f.endsWith(`_${forYouSession.id}.jsonl`)) trimForYouSession(join(dir, f)); }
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
const turnStatus = (text: string) => text.replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim().split(/(?<=[.!?。！？])\s/)[0].slice(0, 200);

/**
 * Tracking without asking the agent: when a session that owns open loops ends a turn, each loop gets a short note
 * of where it stands, and its line records this session as owner with the same status. Returns the loop ids touched.
 */
export function trackTurn(session: { id: string; name?: string; cwd?: string }, lastText: string, dir?: string, now = new Date()): string[] {
	const status = turnStatus(lastText);
	if (!status) return [];
	const mine = readAll(dir).filter(i => i.session === session.id && i.status === "onit");
	for (const i of mine) {
		const last = i.note?.split("\n").at(-1) ?? "";
		if (!last.endsWith(status)) setNote(i.id, addNote(i.note, `${session.name ?? "session"}: ${status}`, now), dir);
	}
	return mine.map(i => i.id);
}



/**
 * The 4u system prompt (brook 11-10): 4u-prompt.md + 4u.md (hub) + people one-liners, nothing else. No live items,
 * lines or card state: 4u reads them with foryou list. SKILL.md is a skill and loads when needed (prompt audit item 7).
 */
const PROMPT_FILE = fileURLToPath(new URL("./4u-prompt.md", import.meta.url));
/** brook 11-18: people live in the about-me skill (loaded when needed), not in 4u's prompt. */
export function coordinatorContext(dir?: string): string {
	return [readFileSync(PROMPT_FILE, "utf8").trim(), readForYouRules(paths(dir).dir).trim()].filter(Boolean).join("\n\n");
}
