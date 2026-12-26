// Chat messages that were sent but never reached the receiver's session (tools 2026-12-26: 5 of 223 in one evening, found by
// comparing the chat log with the session files by hand). Once an hour: every message of the log that is at least 30 min old
// is looked up once in the receiver's session files. One that still waits (inbox, kept, talk mode) is looked up again later.
import { open, readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { chatRoot, dirOf, forward, type Peer } from "../chat/chat.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";
import { userAgent } from "../shared/phi-home.ts";

const HOUR_MS = 3_600_000, DAY_MS = 24 * HOUR_MS, SETTLE_MS = HOUR_MS / 2, CHUNK = 4 << 20;
interface Sent { at: string; from: string; to: string; text: string }
interface State { ran: number; upTo: string; waiting: Sent[]; lost: Sent[]; text?: string }
const KEY = "health-lost-messages";
/** The log's own time format, to the second. */
const stamp = (ms: number) => new Date(ms).toLocaleString("sv-SE");
const idOf = (m: Pick<Sent, "at" | "from" | "text">) => `${m.at}\n${m.from}\n${m.text.trim()}`;

/** The end of a file, far enough back that `reaches` is true for it (or all of it). A session file can be 170 MB. */
async function tail(file: string, reaches: (text: string) => boolean): Promise<string> {
	const f = await open(file);
	try {
		const { size } = await f.stat();
		for (let n = Math.min(size, CHUNK); ; n = Math.min(size, n * 2)) {
			const text = (await f.read(Buffer.alloc(n), 0, n, size - n)).buffer.toString("utf8");
			if (n === size || reaches(text)) return text;
		}
	} finally { await f.close(); }
}

/** The log's messages after `since` (exclusive), oldest first. */
async function sentSince(log: string, since: string): Promise<Sent[]> {
	const HEAD = /^### (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d), (\S+) → (\S+)$/gm;
	const text = await tail(log, t => { const first = HEAD.exec(t); HEAD.lastIndex = 0; return !!first && first[1]! <= since; });
	const heads = [...text.matchAll(HEAD)];
	return heads.map((h, i) => ({ at: h[1]!, from: h[2]!, to: h[3]!, text: text.slice(h.index + h[0].length, heads[i + 1]?.index).trim() })).filter(m => m.at > since);
}

/** What the session files next to `session`'s got since `since`: chat notes by id, and the text of talk mode's batches. */
async function received(sessions: string, session: string, since: string): Promise<{ ids: Set<string>; batches: string } | undefined> {
	const dirs = await readdir(sessions).catch(() => [] as string[]), ids = new Set<string>(); let batches = "", found = false;
	for (const d of dirs) {
		const files = await readdir(join(sessions, d)).catch(() => [] as string[]);
		if (!files.some(f => f.endsWith(`_${session}.jsonl`))) continue;
		found = true;
		// All files of the folder: /new moves the name to a new session file.
		for (const f of files.filter(x => x.endsWith(".jsonl"))) {
			const path = join(sessions, d, f);
			if (stamp((await stat(path)).mtimeMs) < since) continue;
			const text = await tail(path, t => { const at = /"timestamp":"([^"]+)"/.exec(t)?.[1]; return !!at && stamp(Date.parse(at)) < since; });
			for (const line of text.split("\n")) {
				if (!line.includes('"custom_message"')) continue;
				let e: { customType?: string; content?: unknown; details?: { from?: string; text?: string; at?: number } }; try { e = JSON.parse(line); } catch { continue; }
				if (e.customType === "phi-talk-queue") batches += String(e.content);
				else if (e.customType === "phi-chat" && e.details?.at) ids.add(idOf({ at: stamp(e.details.at), from: e.details.from ?? "", text: e.details.text ?? "" }));
			}
		}
	}
	return found ? { ids, batches } : undefined;
}

/** Still on its way: in the inbox, kept for the session, or held by talk mode. */
async function waits(root: string, to: string, session: string, m: Sent): Promise<boolean> {
	const inbox = join(dirOf(root, to), "inbox"), files = await readdir(inbox).catch(() => [] as string[]);
	const texts = await Promise.all(files.map(f => readFile(join(inbox, f), "utf8").catch(() => "")));
	const held = [...texts, JSON.stringify(kvGet(`kept:${session}`, [])), JSON.stringify(kvGet(`talk:${session.replace(/[^\w.-]/g, "_")}`, null))];
	const needle = JSON.stringify(m.text.trim()).slice(1, -1);
	return held.some(t => t.includes(needle));
}

/** Sorts messages into lost and still waiting; the others arrived, or their receiver has no session file here (a finished worker). */
async function lookUp(list: Sent[], o: { root: string; sessions: string }): Promise<{ lost: Sent[]; waiting: Sent[] }> {
	const lost: Sent[] = [], waiting: Sent[] = [], since = list.map(m => m.at).sort()[0] ?? "";
	for (const name of new Set(list.map(m => m.to))) {
		const to = forward(name, o.root), peer: Peer | undefined = await readFile(join(dirOf(o.root, to), "me.json"), "utf8").then(JSON.parse).catch(() => undefined);
		const got = peer?.session && !peer.parent ? await received(o.sessions, peer.session, since) : undefined;
		if (!got) continue;
		for (const m of list.filter(x => x.to === name && !got.ids.has(idOf(x)) && !got.batches.includes(x.text))) (await waits(o.root, to, peer!.session!, m) ? waiting : lost).push(m);
	}
	return { lost, waiting };
}

function tellOf(lost: Sent[]): string {
	const shown = lost.slice(-5).map(m => `${m.at.slice(5)} ${m.from} to ${m.to}`).join(", ");
	return `${lost.length} chat message${lost.length === 1 ? "" : "s"} of the last 24 h never reached the receiver's session: ${shown}; the text is in ~/.pi/agent/chat/log.md`;
}

/** The next look: what was sent since the last one, and what still waited then. */
async function look(s: State | undefined, now: number, o: { root: string; sessions: string }): Promise<State> {
	const day = stamp(now - DAY_MS), upTo = stamp(now - SETTLE_MS), fresh = await sentSince(join(o.root, "log.md"), s && s.upTo > day ? s.upTo : day).catch(() => []);
	const r = await lookUp([...s?.waiting ?? [], ...fresh.filter(m => m.at <= upTo)], o), lost = [...s?.lost ?? [], ...r.lost].filter(m => m.at > day);
	// 2026-12-26: the alert came again each time an old message left the 24 h and the count fell. Only a newly lost one is news.
	return { ran: now, upTo, waiting: r.waiting, lost, text: !r.lost.length && s?.text ? s.text : tellOf(lost) };
}

export async function checkLostMessages(o: { now?: number; root?: string; sessions?: string } = {}): Promise<{ fail?: string; run?: string }> {
	const now = o.now ?? Date.now(), day = stamp(now - DAY_MS);
	let s = kvGet<State | undefined>(KEY, undefined);
	if (!s || now - s.ran >= HOUR_MS) {
		s = await look(s, now, { root: o.root ?? chatRoot(), sessions: o.sessions ?? join(userAgent(), "sessions") });
		kvSet(KEY, s);
	}
	const newest = s.lost.map(m => m.at).sort().at(-1);
	return newest && newest > day ? { fail: s.text ?? tellOf(s.lost), run: newest } : {};
}
