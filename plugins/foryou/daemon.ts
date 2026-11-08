#!/usr/bin/env node
// Proactive daemon: receive (any source adapter) -> judge (one model call) -> the one list.
// Views (Mac For you list, Pix Remote "For you") read the list; this process never shows UI itself.
// Usage: node plugins/foryou/daemon.ts [--once] [--dry-run]
//        node plugins/foryou/daemon.ts act <id>      mark "on it", start a Pi session on the next step
//        node plugins/foryou/daemon.ts later <id>    same as dismiss (no Later state since 11-08)
//        node plugins/foryou/daemon.ts note <id> "<progress>"  add a line to the loop's brief
//        node plugins/foryou/daemon.ts next <id> "<button>" "<next step>" ["<what is done>"]  step done; next one is brook's
//        node plugins/foryou/daemon.ts finished <id> "<what was done>"  whole loop done; brook checks and closes it
//        node plugins/foryou/daemon.ts done <id>     brook handled it himself
//        node plugins/foryou/daemon.ts now <id>      bring a parked loop back now
//        node plugins/foryou/daemon.ts open <id>     show the session that is on it
//        node plugins/foryou/daemon.ts dismiss <id>  drop for good
//        node plugins/foryou/daemon.ts list          print open loops (id, status, title) and exit
import { knob, knobSet } from "../core/knobs.ts";
import { mirrorUsageFile } from "../../packages/accountkit/index.ts";
import { runParity } from "../../state/parity.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { remoteDefaultPort, remoteTokenPath } from "../core/hub-paths.ts";
import { gapLine, pageBack, isMe, newSince, saveState, firstSeen, preparePrompt, defaultConfig, isOpen, judgePrompt, parseInbox, parsePile, pilePrompt, pruneLog, staleOnit, trackHealth, healthSummary, silentSources, sourceKind, type Problem, planBatch, parseVerdict, paths, sourceKey, underLimit, updateLine, wakeTime, type Config, type Item, type WorkSession } from "./proactive.ts";
import { listCards, memoryAll, memoryDir, memoryForPrompt, migrateMemory, tidyPrompt } from "./proactive-memory.ts";
import { describeProposal, listProposals, proposalTarget, proposeMemory } from "./memory-proposals.ts";
import { loopEvent } from "./proactive-store.ts";
import { reviewScheduled } from "./review-schedule.ts";
import { DEFAULT_AT, markReviewed, readSchedule, reviewDue, setScheduleAt, weekCard, weekSummary } from "./filter-review.ts";
import { applyLineEdits, linesForPrompt, readLines, writeLines } from "./proactive-lines.ts";
import { ensureUnlocked } from "./unlock.ts";
import { readStatus, statusBoard } from "./session-status.ts";
import { clearQueue, heldPrompt, holdBatch, readQueue, threadActive, brookActiveAt, urgentLine } from "../core/foryou-queue.ts";
import { filterPrompt, forcedRow, forwardPrompt, midThreadPlan, mineClosing, mustPass, parseFilter, personalQuiet, reviewPrompt, type Forward } from "./forward.ts";
import { readRules, ruleVerdict } from "./filtered.ts";
import { fastSources, fromKnown, knownPeople, underBudget } from "./fast-lane.ts";
import { behavior } from "../core/behavior.ts";
import { watchDocs } from "./docs-watch.ts";
import { docsCommentsFile } from "./proactive-sources.ts";
import { addLive, clearClosed, clearLive, commentPrint, liveSourcesToCheck, readLive, repliedSince } from "./live-strip.ts";
import { adapterFor, autoQuitApps, magicQuitList, dingLooksStale, dingNewest, dingSyncedAt, expandSources } from "./proactive-sources.ts";
import { probeApp } from "./access.ts";
import { checkGmailAuth, gmailProblem } from "./gmail-health.ts";
import { whoFor } from "./who.ts";
import { askWithFallback, FALLBACK_MODEL, quotaProblem } from "./model-call.ts";
import { ackSeen } from "./feishu-ack.ts";
import { actItem, createItem, finishedItem, startForYou, suggestItem, readOpen, dismissItem, doneItem, nextItem, noteItem, nowItem, openItem } from "./proactive-store.ts";

const P = paths();
const once = process.argv.includes("--once");
const dry = process.argv.includes("--dry-run");
const pixAnthropic = join(dirname(fileURLToPath(import.meta.url)), "..", "pix-anthropic", "index.ts");
/** A repeating error is logged when it starts and when it changes, not every round. */
const lastErr = new Map<string, string>();
/** Apps whose data was blocked last round (lost Full Disk Access); rechecked every 30 s until readable. */
// Gmail login: checked at most hourly; a failure is one stable health entry.
let gmail = { at: 0, state: "ok" as Awaited<ReturnType<typeof checkGmailAuth>>, since: "" };
/** Fast-lane judge budget: batches per rolling hour (PIX_FAST_BUDGET). */
// Read per use from Settings (~/.pix/behavior.json), else PIX_FAST_BUDGET, else 20.
const fastBudget = () => behavior("fastBudget");
const fastJudged: number[] = [];
const blockedApps = new Set<"wechat" | "dingtalk">();
const accessBack = async () => { for (const a of blockedApps) if (await probeApp(a) !== "ok") return false; return true; };
const logOnce = (s: string) => { const k = s.split(":")[0]; if (lastErr.get(k) === s) return false; lastErr.set(k, s); return true; };
const log = (s: string) => { const line = `[${new Date().toISOString()}] ${s}\n`; process.stdout.write(line); try { appendFileSync(P.log, line); } catch { /* */ } };
const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

function setup(): Config {
	mkdirSync(P.dir, { recursive: true });
	if (!existsSync(P.config)) writeFileSync(P.config, JSON.stringify(defaultConfig, null, 2));
	if (!existsSync(P.memory) && !existsSync(memoryDir(P.dir))) writeFileSync(P.memory, "# Proactive memory\n\nWhat I care about, open promises, project state. Edit freely.\n");
	if (migrateMemory(P.dir)) log("memory: moved memory.md into memory/ cards");
	return { ...defaultConfig, ...readJson(P.config, {}) };
}

/** One tool-less, sessionless model call through Pi, so any provider Pi is logged into works. */
async function ask(prompt: string, model: string): Promise<string> {
	const ext = model.startsWith("pix-anthropic/") ? ["-e", pixAnthropic] : [];
	const child = execFile("pi", ["-p", "--no-session", "-nt", "-ne", ...ext, "--model", model, "--thinking", "low"], { maxBuffer: 1 << 22, timeout: 120_000 });
	child.stdin?.end(prompt);
	let out = "", err = ""; child.stdout?.on("data", d => (out += d)); child.stderr?.on("data", d => (err += d));
	// The reason (e.g. "Codex error: The usage limit has been reached") goes with the error: a bare "pi exited 1" hid a quota for 37 h.
	await new Promise<void>((ok, bad) => child.on("close", c => (c === 0 ? ok() : bad(new Error(`pi exited ${c}${(why => why ? `: ${why}` : "")(err.split("\n").map(l => l.trim()).filter(l => l && !/^Warning:/.test(l)).at(-1)?.slice(0, 200))}`)))));
	return out;
}

/** Main model, or the Claude fallback while it is out of quota (rechecked every 30 min). */
let quota: { model: string; since: string; at: number; fallbackOk: boolean } | undefined;
async function judgeAsk(prompt: string, cfg: Config): Promise<string> {
	const fallback = (cfg as { fallbackModel?: string }).fallbackModel ?? FALLBACK_MODEL;
	const cooling = !!quota && Date.now() - quota.at < 30 * 60_000;
	try {
		const r = await askWithFallback(ask, prompt, cfg.model, fallback, cooling);
		if (r.quota) { if (!quota) log(`model: ${cfg.model} out of quota (${r.quota.error.slice(0, 120)}); using ${fallback}`); quota = { model: cfg.model, since: quota?.since ?? new Date().toISOString(), at: cooling ? quota!.at : Date.now(), fallbackOk: true }; }
		else if (quota) { log(`model: ${cfg.model} works again`); quota = undefined; }
		return r.out;
	} catch (e) { if (quota) quota.fallbackOk = false; throw e; }
}

/** One line per judgment in judgments.jsonl: what the judge saw, what it said, what changed. For tuning. */
const judged = (entry: Record<string, unknown>) => { try { appendFileSync(P.judgments, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n"); } catch { /* */ } };

/** What brook is working on: open Pi sessions from the Remote hub (name, folder, current todo, last line). */
async function workSessions(): Promise<WorkSession[]> {
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/sessions`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) });
		const list = res.ok ? await res.json() as any[] : [];
		return list.filter(s => s.id !== "pix-foryou").slice(0, 12).map(s => ({ id: String(s.id), name: String(s.name ?? ""), cwd: String(s.cwd ?? ""), busy: !!s.busy, todo: s.todo ? String(s.todo).slice(0, 160) : undefined, preview: s.preview ? String(s.preview).slice(0, 160) : undefined }));
	} catch { return []; }
}

const DAY = 86_400_000;
/**
 * Once an hour: ask the judge which open loops are finished, stale, or duplicates, and close them.
 * Once a week: tidy long memory cards (merge duplicates, drop outdated lines). Both are logged.
 */
async function housekeeping(cfg: Config, state: Record<string, string>, work: WorkSession[]) {
	const now = Date.now();
	// Weekly filter review (brook 11-08): ask once when; then one card per week at that time.
	if (!dry) { const fr = readSchedule();
		const open = readOpen().some(i => i.sourceKey === "foryou:filter-review");
		// brook 11-09: one weekly card with the filter and memory, Sunday 20:00 unless he picked a time.
		if (!fr.at) { setScheduleAt(DEFAULT_AT); for (const i of readOpen()) if (i.sourceKey === "foryou:filter-review") doneItem(i.id); log(`filter review: default ${DEFAULT_AT}`); }
		else if (reviewDue(fr, now) && !open) { const w = weekSummary(), m = listProposals(P.dir).map(p => ({ by: p.by, target: proposalTarget(p), text: describeProposal(p) }));
			createItem(weekCard(w, m)); markReviewed(); log(`weekly review: ${w.length} chats, ${m.length} memory`); } }
	// Forward mode: no automatic review unless knob review.on (brook cancelled it). When on: once a day, at 00:00 Shanghai (brook 11-06; was hourly), with its full context.
	if (cfg.mode === "forward") {
		if (reviewScheduled(state["@review"], now) && !(await forYouThreadActive())) {
			const open = parseInbox(existsSync(P.inbox) ? readFileSync(P.inbox, "utf8") : "").filter(isOpen);
			if (open.length) {
				const text = reviewPrompt({ open, since: state["@review"], board: statusBoard(readStatus()) });
				const ok = await hubPrepare(text) || await startForYou(text).then(() => true, () => false);
				log(`review: ${open.length} open -> ${ok ? "For you" : "For you not open; next run"}`);
			}
			state["@review"] = new Date(now).toISOString();
		}
		return;
	}
	// Hourly: close finished loops and offer job cards for loops that match a session open now.
	if (now - Date.parse(state["@pile"] ?? "0") > knob("foryou.pileMin") * 60_000) {
		const items = parseInbox(existsSync(P.inbox) ? readFileSync(P.inbox, "utf8") : "");
		const open = items.filter(isOpen);
		if (open.length) {
			try {
				const prompt = pilePrompt({ me: cfg.me, memory: existsSync(memoryDir(P.dir)) ? memoryAll(P.dir) : "", open, now: new Date().toString(), work });
				const raw = await judgeAsk(prompt, cfg);
				// A loop due today or later is never closed as stale (it closed "DataBento 测试" on its due day).
				const today = new Date().toLocaleDateString("sv");
				const v = parsePile(raw, new Set(open.map(i => i.id)), new Set(work.map(w => w.id)), new Set(open.filter(i => i.due && i.due >= today).map(i => i.id)));
				const stamp = new Date().toISOString();
				if (!dry) {
					for (const c of v.close) { const r = { id: c.id, status: "resolved", at_status: stamp, closedWhy: c.why }; appendFileSync(P.inbox, JSON.stringify(r) + "\n"); loopEvent(r); };
					for (const r of v.route) { const it = open.find(i => i.id === r.id)!; if (it.status === "pending" && !it.suggest) suggestItem(r.id, { id: r.to, name: work.find(w => w.id === r.to)?.name }); }
					for (const c of v.choices) appendFileSync(P.inbox, JSON.stringify({ id: c.id, choices: c.choices, at_status: stamp }) + "\n");
					for (const m of v.merge) { const r = { id: m.drop, status: "resolved", at_status: stamp, closedWhy: `merged into ${m.keep}: ${m.why}` }; appendFileSync(P.inbox, JSON.stringify(r) + "\n"); loopEvent(r); };
				}
				judged({ kind: "pile", open: open.map(i => ({ id: i.id, title: i.title, at: i.at, status: i.status })), work: work.map(w => w.id), raw, close: v.close, merge: v.merge, route: v.route, choices: v.choices });
				log(`pile: ${open.length} open -> closed ${v.close.length}, merged ${v.merge.length}, cards ${v.route.length}, buttons ${v.choices.length}`);
			} catch (e) { log(`pile: error ${(e as Error).message}`); judged({ kind: "error", source: "pile", error: (e as Error).message }); }
		}
		state["@pile"] = new Date(now).toISOString();
	}
	if (existsSync(memoryDir(P.dir)) && now - Date.parse(state["@tidy"] ?? "0") > knob("foryou.tidyDays") * DAY) {
		for (const c of listCards(P.dir).filter(c => c.text.split("\n").length > 15)) {
			try {
				const out = (await judgeAsk(tidyPrompt(c.name, c.text, new Date().toDateString()), cfg)).trim().replace(/^```\w*\n|\n```$/g, "");
				if (!out.startsWith("#") || out.length < 20) continue;
				// The tidy is a proposal too: brook sees the rewrite and saves it or not.
				if (!dry) { proposeMemory(P.dir, { by: "For you tidy", why: `${c.text.split("\n").length} -> ${out.split("\n").length} lines`, change: { type: "card-rewrite", card: c.name, text: out, before: c.text } }); log(`tidy ${c.name}: proposed`); }
				judged({ kind: "tidy", card: c.name, before: c.text, after: out });
			} catch (e) { log(`tidy ${c.name}: error ${(e as Error).message}`); judged({ kind: "error", source: `tidy ${c.name}`, error: (e as Error).message }); }
		}
		state["@tidy"] = new Date(now).toISOString();
	}
	// Weekly: the judgment log keeps the last 30 days.
	if (now - Date.parse(state["@prune"] ?? "0") > 7 * DAY) {
		if (existsSync(P.judgments) && !dry) { const before = readFileSync(P.judgments, "utf8"), after = pruneLog(before, now); if (after.length !== before.length) { writeFileSync(P.judgments, after); log(`judgments: pruned to last 30 days (${before.split("\n").length - 1} -> ${after.split("\n").length - 1} lines)`); } }
		state["@prune"] = new Date(now).toISOString();
	}
}

async function tick(cfg: Config, fast = false, only?: Source[]) {
	const state = readJson<Record<string, string>>(P.state, {}), base = { ...state };
	const tickStarted = new Date().toISOString();
	try { mirrorUsageFile(); } catch { /* Kaji's readings reach the log on the next tick */ }
	// Parity of the old stores vs the log, once a Shanghai day (step 2 of docs/architecture-map.md); results are watchdog events.
	{ const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); if (state.parityDay !== day) { try { runParity(); } catch { /* next tick */ } state.parityDay = day; } }
	const work = await workSessions();
	const failed: { source: string; error: string }[] = [], fine: string[] = [];
	let sources = cfg.sources;
	const forwards: Forward[] = [];
	const pendingMarks: (() => void)[] = [];
	if (only) sources = only;
	else if (fast) sources = await fastSources(cfg, state, (w, e) => { if (logOnce(`fast ${w}: ${e.message}`)) log(`fast ${w}: ${e.message.slice(0, 160)}`); });
	// Each fast tick also looks at every chat with a live-strip row, so a reply as brook there (typed, or an agent
	// answering as him) clears it within a minute even when that chat has no new ask.
	if (fast) { for (const r of liveSourcesToCheck(readLive(P.dir), sources)) {
		try { const msgs = await adapterFor(r).fetch(r); if (repliedSince(msgs, sourceKey(r), String(r.me ?? cfg.me), P.dir)) log(`live: ${r.name} cleared (brook replied)`); }
		catch (e) { if (logOnce(`live check ${r.name}`)) log(`live check ${r.name}: ${(e as Error).message.slice(0, 120)}`); }
	} }
	else try {
		if (!dry && cfg.sources.some(x => /wechat|dingtalk/i.test(x.kind))) { const u = await ensureUnlocked(); if (u !== "open") log(`mac: ${u}`); }
		sources = await expandSources(cfg.sources, {
			onSuccess: src => fine.push(src.name),
			onError: (src, e) => { failed.push({ source: src.name, error: e.message }); if (logOnce(`${src.name}: ${e.message}`)) log(`${src.name}: expand error ${e.message}`); judged({ kind: "error", source: src.name, sourceKey: sourceKey(src), error: e.message.slice(0, 2000) }); },
		});
	} catch (e) { log(`expand sources: ${(e as Error).message}`); judged({ kind: "error", source: "expand sources", error: (e as Error).message.slice(0, 2000) }); sources = cfg.sources.filter(s => !adapterFor(s).expand); }
	for (const src of sources) {
		try {
			const adapter = adapterFor(src);
			let msgs = await adapter.fetch(src);
			// More than one window piled up since the cursor: page back to it (cap 300); deeper than that, tell For you.
			if (state[sourceKey(src)] && !src.always) {
				const r = await pageBack(msgs, state[sourceKey(src)], state[`${sourceKey(src)}@t`], adapter.fetchN && (n => adapter.fetchN!(src, n)));
				if (r.msgs !== msgs) log(`${src.name}: paged back to ${r.msgs.length} msgs to reach the cursor`);
				msgs = r.msgs;
				if (r.gap && !dry) { const line = gapLine(src.name, r.gap, adapter.howToRead(src, [])); const mid = await forYouThreadActive(); if (mid) holdBatch(line, P.dir); log(`${src.name}: gap ${r.gap.from} to ${r.gap.to} -> ${mid ? "held (brook is in a thread with For you)" : (await hubPrepare(line)) ? "For you" : "For you not open"}`); judged({ kind: "gap", source: src.name, sourceKey: sourceKey(src), ...r.gap }); }
			}
			// Fast lane: Gmail only from people For you knows; the rest waits for the full sweep (cursor not moved).
			if (fast && src.fastKnownOnly) { const known = fromKnown(newSince(msgs, state[sourceKey(src)], state[`${sourceKey(src)}@t`]), knownPeople(memoryDir(P.dir))); if (!known.length) continue; }
			if (fast && !underBudget(fastJudged, Date.now(), fastBudget())) { if (logOnce("fast: budget")) log(`fast: judge budget (${fastBudget()}/h) used; the rest waits for the full sweep`); break; }
			fine.push(src.name);
			const key = sourceKey(src);
			const last = msgs.at(-1)?.id;
			const mark = () => { if (last) { state[key] = last; state[`${key}@t`] = msgs.at(-1)!.time; if (!dry) saveState(P.state, state, base); } };
			if (!state[key] && !src.always) { // new chat (unfiltered sources send every open item the first time): the first daemon run marks all seen; later, judge what came since the last check
				const { cursor } = firstSeen(msgs, state["@tick"], -new Date().getTimezoneOffset() / 60);
				if (cursor.id === last || !last) { mark(); log(`${src.name}: cursor set (${msgs.length} msgs)`); continue; }
				state[key] = cursor.id; state[`${key}@t`] = cursor.time;
				log(`${src.name}: new chat, judging ${msgs.length - 1 - msgs.findIndex(m => m.id === cursor.id)} recent msgs`);
			}
			const items = parseInbox(existsSync(P.inbox) ? readFileSync(P.inbox, "utf8") : "");
			const { fresh: fresh0, context: ctx, judge: judge0 } = planBatch(msgs, state[key], String(src.me ?? cfg.me), items.filter(i => isOpen(i) && i.sourceKey === key).length, state[`${key}@t`], src.chat === "private");
			// Unfiltered sources (review comments): his own comments count too; already-resolved ones are not sent.
			// A comment resolved since its row was made clears that row (the strip shows only open comments).
type Doc = Msg & { resolved?: boolean; test?: boolean };
			const openIds = new Set((msgs as Doc[]).filter(m => !m.resolved).map(m => m.id));
			if (src.always && !dry && clearClosed(key, r => openIds.has(r), P.dir)) log(`live: ${src.name} cleared (comments resolved)`);
			// Docs comments: "new" = a comment whose id+status+note+text changed since it was last seen (the file is
			// rewritten and lines move, so a position cursor re-sent old ones, 10-28 12:13). Seen prints live in state.
			const seenKey = `${key}#seen`, seen: Record<string, string> = src.always ? (() => { try { return JSON.parse(state[seenKey] ?? "{}"); } catch { return {}; } })() : {};
			const fresh = src.always ? (msgs as Doc[]).filter(m => seen[m.id] !== commentPrint(m) && !m.resolved && !m.test) : fresh0, judge = src.always ? fresh.length > 0 : judge0;
			if (src.always) { const prev = state[seenKey]; state[seenKey] = JSON.stringify(Object.fromEntries((msgs as Doc[]).map(m => [m.id, commentPrint(m)]))); if (!fresh.length && prev !== state[seenKey] && !dry) saveState(P.state, state, base); }
			// His own message is the newest here: he has handled this chat; its live-strip row goes.
			if (!dry && repliedSince(msgs, key, String(src.me ?? cfg.me), P.dir)) log(`live: ${src.name} cleared (brook replied)`);
			// Advance the cursor only once the batch is judged; a failed model call retries next tick.
			if (!judge) { if (fresh.length) judged({ kind: "skip", source: src.name, sourceKey: key, me: String(src.me ?? cfg.me), fresh: fresh.map(m => ({ id: m.id, sender: m.sender })), why: "only his own messages and no open loop here" }); mark(); continue; }
			// New flow: the cheap model only filters; what passes goes to For you, which decides.
			if (cfg.mode === "forward") {
				const memory = existsSync(memoryDir(P.dir)) ? memoryForPrompt(P.dir, { msgs: [...ctx, ...fresh], source: src }) : existsSync(P.memory) ? readFileSync(P.memory, "utf8") : "";
				const prompt = filterPrompt({ me: String(src.me ?? cfg.me), source: src, context: ctx, fresh, memory, lines: linesForPrompt(readLines(P.dir)) });
				let raw = "";
				// Meeting notes brook attended always go to For you: the summary and 待办 are his to sort, not the cheap filter's.
				const forced = fresh.filter(m => mustPass(m, (cfg as { passList?: string[] }).passList, { me: String(src.me ?? cfg.me), mail: /gmail|mail/i.test(src.kind) }));
				// brook's per-chat rule from the Filtered view: always show / always mute, before the model.
				const rule = ruleVerdict(readRules(P.dir)[key], fresh.map(m => m.id));
				// His own reply in a chat with an open item is how that item gets closed: always forward it, never let the filter drop it.
				const mine = mineClosing(fresh, String(src.me ?? cfg.me), items.filter(i => isOpen(i) && i.sourceKey === key).length);
				if (mine.length && !forced.length) raw = JSON.stringify({ pass: true, why: `brook replied here; ${items.filter(i => isOpen(i) && i.sourceKey === key).length} open item(s) here may be done`, ids: mine.map(m => m.id) });
				else if (forced.length) { const r = forcedRow(forced); raw = JSON.stringify({ pass: true, why: `${r.who}: ${r.gist}`, ids: forced.map(m => m.id), ...r }); log(`${src.name}: pass list (${forced.map(m => m.sender).slice(0, 3).join(", ")})`); }
				else if (rule) raw = JSON.stringify(rule);
				else if (src.always) raw = JSON.stringify({ pass: true, why: `${fresh.length} new ${src.name.toLowerCase()}`, ids: fresh.map(m => m.id), who: [...new Set(fresh.map(m => m.sender))].slice(0, 2).join(", "), gist: fresh.length === 1 ? fresh[0].text.slice(0, 80) : `${fresh.length} review comments` })
				else if (src.kind === "feishu-meeting") raw = JSON.stringify({ pass: true, why: "meeting notes: summary and 待办", ids: fresh.map(m => m.id) });
				else try { raw = await judgeAsk(prompt, cfg); } catch (e) { failed.push({ source: "model", error: (e as Error).message }); judged({ kind: "filter", source: src.name, sourceKey: key, error: (e as Error).message.slice(0, 2000) }); continue; }
				fine.push("model");
				if (fast) fastJudged.push(Date.now());
				const v = parseFilter(raw);
				judged({ kind: "filter", source: src.name, sourceKey: key, fresh: fresh.map(m => ({ id: m.id, sender: m.sender, time: m.time, text: m.text.slice(0, 1500) })), raw, verdict: v });
				if (!v) { log(`${src.name}: ${fresh.length} new -> bad filter reply: ${raw.slice(0, 120)}`); continue; }
				log(`${src.name}: ${fresh.length} new -> ${v.pass ? "PASS" : "drop"}: ${v.why}`);
				if (v.pass) forwards.push({ source: src, sourceKey: key, fresh, context: ctx, why: v.why, ids: v.ids, urgent: v.urgent, who: v.who, gist: v.gist, ...(mine.length && !forced.length ? { own: true } : {}), howToRead: adapter.howToRead(src, v.ids.length ? v.ids : fresh.map(m => m.id)) });
				else mark();
				if (v.pass) pendingMarks.push(mark);
				// Seen reaction on Feishu: off by default (brook 11-03, no auto OK reactions). Opt in with cfg.feishuSeenReaction=true.
				if (v.pass && !dry && src.kind === "feishu" && (cfg as { feishuSeenReaction?: boolean }).feishuSeenReaction === true) {
					const done = new Set<string>(JSON.parse(state["feishu-seen"] ?? "[]"));
					const added = await ackSeen({ lark: async a => (await new Promise<string>((ok, no) => execFile("lark-cli", a, { timeout: 30_000, maxBuffer: 1 << 22 }, (e, out) => e ? no(e) : ok(out)))), src, fresh, ids: v.ids.length ? v.ids : fresh.map(m => m.id), me: String(src.me ?? cfg.me), done, log });
					state["feishu-seen"] = JSON.stringify([...done].slice(-500));
					if (added.length) log(`${src.name}: seen reaction on ${added.length}`);
				}
				continue;
			}
			// All open loops from every source, so a reply here can move a loop and duplicates merge.
			const pending = items.filter(isOpen).slice(-20);
			const feedback = items.filter(i => !isOpen(i)).slice(-10);
			const cards = existsSync(memoryDir(P.dir));
			const memory = cards ? memoryForPrompt(P.dir, { msgs: [...ctx, ...fresh], source: src, extra: pending.map(p => p.title).join("\n") }) : existsSync(P.memory) ? readFileSync(P.memory, "utf8") : "";
			const prompt = judgePrompt({ lines: linesForPrompt(readLines(P.dir), pending), me: String(src.me ?? cfg.me), memory, source: src, context: ctx, fresh, pending, feedback, now: new Date().toString(), work, cards });
			let raw = "";
			try { raw = await judgeAsk(prompt, cfg); } catch (e) { failed.push({ source: "model", error: (e as Error).message }); judged({ kind: "judge", source: src.name, sourceKey: key, me: String(src.me ?? cfg.me), fresh, context: ctx, prompt, error: (e as Error).message }); throw e; }
			fine.push("model");
			const v = parseVerdict(raw);
			// The judge's memory edits are only proposed (brook 11-05): nothing is saved without his Save tap.
			const changes = v && cards && !dry ? v.cards.filter(e => e.add.length || e.remove.length).map(e => proposeMemory(P.dir, { by: `For you (${src.name})`, change: { type: "card-edit", card: e.card, add: e.add, remove: e.remove, source: src.name } })) : [];
			if (changes.length) log(`memory: proposed ${changes.length}`);
			if (v && !cards && (v.memory.add.length || v.memory.remove.length) && !dry) {
				proposeMemory(P.dir, { by: `For you (${src.name})`, change: { type: "card-edit", card: "index", add: v.memory.add, remove: v.memory.remove, source: src.name } });
				log(`memory: proposed +${v.memory.add.length} -${v.memory.remove.length}`);
			}
			mark();
			judged({ kind: "judge", source: src.name, sourceKey: key, me: String(src.me ?? cfg.me), fresh, context: ctx, pending: pending.map(p => p.id), work: work.map(w => w.id), memoryChars: memory.length, prompt, raw, verdict: v, cardChanges: changes, dry });
			if (!v) { log(`${src.name}: ${fresh.length} new -> bad verdict: ${raw.slice(0, 120)}`); continue; }
			const open = new Set(pending.map(p => p.id));
			const close = v.close.filter(id => open.has(id));
			const update = v.update.filter(u => open.has(u.id) && !close.includes(u.id));
			log(`${src.name}: ${fresh.length} new -> ${v.alerts.length ? v.alerts.map(a => `ALERT ${a.title}`).join("; ") : "nothing"}${update.length ? `, updated ${update.map(u => `${u.id}${u.state ? `→${u.state}` : ""}`).join(",")}` : ""}${close.length ? `, resolved ${close.join(",")}` : ""}`);
			if (dry) continue;
			const now = Date.now(), stamp = new Date(now).toISOString();
			if (v.lines.length) {
				const r = applyLineEdits(readLines(P.dir), v.lines);
				if (r.changed.length) { writeLines(r.lines, P.dir); log(`lines: ${r.changed.join(", ")}`); }
			}
			for (const id of close) { const r = { id, status: "resolved", at_status: stamp }; appendFileSync(P.inbox, JSON.stringify(r) + "\n"); loopEvent(r); }
			for (const u of update) { const r = updateLine(pending.find(p => p.id === u.id)!, u, now); appendFileSync(P.inbox, JSON.stringify(r) + "\n"); loopEvent(r as any); }
			const listed = [...items];
			for (const { state, to, ...a } of v.alerts) {
				// Over the hourly limit an alert still enters the list, just without a push (quiet).
				// A new loop that is already parked (e.g. waiting on someone) is quiet and comes back later.
				const parked = state === "waiting";
				const it: Item = { ...a, ...(a.who ? { who: whoFor(a.who.name, String(src.name), key) } : {}), id: randomUUID().slice(0, 8), at: stamp, source: src.name, sourceKey: key, project: src.project ?? a.project, howToRead: adapter.howToRead(src, a.refs), status: parked ? state : "pending", ...(parked ? { wakeAt: wakeTime(a.due, now, state === "waiting" ? 3 : 7), quiet: true } : underLimit(listed, cfg.maxPerHour) ? {} : { quiet: true }) };
				listed.push(it);
				appendFileSync(P.inbox, JSON.stringify(it) + "\n");
				loopEvent({ id: it.id, status: it.status ?? "pending", line: it.line, title: it.title }, "created");
				clearLive(key, P.dir);
				// The judge thinks a live session is already on this: offer a job card there (brook decides).
				const target = to ? work.find(w => w.id === to) : undefined;
				if (target && !parked) { suggestItem(it.id, { id: target.id, name: target.name }); log(`card: ${it.id} -> ${target.name}`); }
				// Proactive: For you prepares the next step now, so the card brings a draft, not only a notice.
				if (!parked) log(`prepare: ${it.id} ${(await hubPrepare(preparePrompt(it))) ? "queued in For you" : "For you not open; skipped"}`);
			}
		} catch (e) { failed.push({ source: src.name, error: (e as Error).message }); log(`${src.name}: error ${(e as Error).message}`); judged({ kind: "error", source: src.name, sourceKey: sourceKey(src), error: (e as Error).message.slice(0, 2000) }); }
	}
	// Everything that passed goes to For you as one message; cursors move only once it is delivered.
	// While brook is mid-thread with For you, batches wait in a queue (urgent ones still get one line);
	// once the thread goes quiet, everything held goes over as one message.
	const active = !dry && await forYouThreadActive();
	if (forwards.length && !dry) {
		const text = forwardPrompt(forwards, new Date(), cfg.me);
		// brook's rule (11-03): while he is mid-thread with For you, the daemon never writes into that chat. Asks show
		// as strip rows (urgent marked), the batch is held and goes over as one message once he is quiet.
		// Friends' WeChat (10-31, 曹阳) gets its strip row but stays out of the held batch too.
		const plan = midThreadPlan(forwards, active, personalQuiet);
		for (const { f, urgent } of plan.strip) addLive(P.dir, { source: f.source.name, sourceKey: f.sourceKey, why: f.why, ...(f.source.always ? { verb: "do" as const, refs: f.ids } : {}), ...(f.who ? { who: f.who } : {}), ...(f.gist ? { gist: f.gist } : {}), ...(urgent ? { urgent: true } : {}) });
		if (active) {
			if (plan.hold.length) holdBatch(forwardPrompt(plan.hold, new Date(), cfg.me), P.dir);
			for (const m of pendingMarks) m();
			log(`forward: ${plan.hold.map(f => f.source.name).join(", ")} -> strip ${plan.strip.length}${plan.strip.some(s => s.urgent) ? ` (${plan.strip.filter(s => s.urgent).length} urgent)` : ""}, batch held (brook is in a thread with For you)`);
		} else {
			const sent = await hubPrepare(text) || await startForYou(text).then(() => true, () => false);
			log(`forward: ${forwards.map(f => f.source.name).join(", ")} -> ${sent ? "For you" : "not delivered; retry next round"}`);
			if (sent) for (const m of pendingMarks) m();
		}
	}
	if (!dry && !active) {
		const held = readQueue(P.dir);
		if (held.length && await hubPrepare(heldPrompt(held))) { clearQueue(P.dir); log(`held: ${held.length} batches delivered`); }
	}
	// The fast lane stops here: health, housekeeping and the WeChat screen check belong to the full sweep
	// (its source list is partial, so health would wrongly drop chats).
	if (fast) { if (!dry) saveState(P.state, state, base); return; }
	// WeChat screen read (the path replies go out on): a read-only capture + OCR sanity check every 30 min, so a blind
	// capture (privacy cover, wrong window: 10-28) shows on For you instead of every send being refused. Never types.
	// Off by default: from the launchd app, the capture needs Automation access to System Events, and asking for it
	// pops a macOS permission dialog on brook's screen (10-28 16:02). Sessions run `wechat.ts check` before sending.
	if (!dry && process.env.PIX_WX_SCREEN_CHECK === "1" && cfg.sources.some(x => /wechat/i.test(x.kind)) && Date.now() - Date.parse(state["@wxscreen"] ?? "0") > 30 * 60_000) {
		state["@wxscreen"] = new Date().toISOString();
		const r = await wechatScreenCheck();
		if (r.ok) fine.push("WeChat screen"); else { failed.push({ source: "WeChat screen", error: r.why }); if (logOnce(`WeChat screen: ${r.why}`)) log(`WeChat screen: ${r.why}`); }
	}
	// Sources that keep failing show at the top of For you (phone and Mac) until they work again.
	if (!dry) {
		const old = readJson<{ state?: Record<string, Problem> }>(P.health, {}).state ?? {};
		const next = trackHealth(old, failed.filter((f, i, a) => a.findIndex(x => x.source === f.source) === i), fine, new Date().toISOString(), sources.map(s => s.name));
		// Last good read per source kind; a kind silent for 6+ h is a problem even when failures look sporadic.
		const prev = readJson<{ seen?: Record<string, string> }>(P.health, {}).seen ?? {}, at = new Date().toISOString();
		const seen = { ...prev }; for (const n of fine) { const k = sourceKind(n); if (k) seen[k] = at; }
		const kinds = [...new Set(cfg.sources.map(s => sourceKind(s.name)).filter(Boolean))];
		for (const k of kinds) seen[k] ??= at;  // start the clock for a kind never seen
		// A read that works on a stale local DB is not "seen": DingTalk counts only up to its newest message.
		// Quiet nights are normal, so this uses 24 h, not the silence window.
		const dingStale = dingLooksStale(dingNewest.at, dingSyncedAt()) ? [{ text: `DingTalk: newest message is ${Math.round((Date.now() - Date.parse(dingNewest.at)) / 3_600_000)} h old (app closed or not syncing?)`, since: dingNewest.at }] : [];
		if (dingNewest.launched) { log("DingTalk was not running: started it (open -ga DingTalk)"); dingNewest.launched = false; }
		if (Date.now() - gmail.at > 3_600_000) { const st = await checkGmailAuth(); gmail = { at: Date.now(), state: st === "unknown" ? gmail.state : st, since: st === "ok" ? "" : gmail.since || at }; }
		const quitters = autoQuitApps(await magicQuitList()).map(a => ({ text: `MagicQuit quits ${a} after idling; For you misses its messages. Turn it off for ${a} in MagicQuit.`, since: at }));
		const problems = [...healthSummary(next), ...silentSources(seen, kinds, Date.now(), Number(process.env.PIX_SILENT_HOURS ?? 6)), ...dingStale, ...quitters, ...gmailProblem(gmail.state, gmail.since), ...quotaProblem(quota)];
		blockedApps.clear();
		for (const f of failed) if (/lost Full Disk Access/.test(f.error)) blockedApps.add(f.source.startsWith("WeChat") ? "wechat" : "dingtalk");
		if (JSON.stringify(problems) !== JSON.stringify(readJson<{ problems?: unknown }>(P.health, {}).problems ?? [])) log(`health: ${problems.map(p => p.text).join("; ") || "all fine"}`);
		writeFileSync(P.health, JSON.stringify({ state: next, problems, seen }, null, 2));
	}
	// "On it" loops untouched for 6 h come back to brook: no loop sits silently in "Pi is on it".
	if (!dry) for (const it of staleOnit(parseInbox(existsSync(P.inbox) ? readFileSync(P.inbox, "utf8") : ""), Date.now())) {
		// Silent: it goes back to the list (not a pushed card). The pile check closes it if the work is done.
		// Back to needs-you, never "later" (brook 11-08: two states, Do or Close).
		{ const r = { id: it.id, status: "pending", wakeAt: null, quiet: true, note: `${it.note ? `${it.note}\n` : ""}- ${new Date().toISOString().slice(0, 10)}: no progress for 6 h; parked` , at_status: new Date().toISOString() }; appendFileSync(P.inbox, JSON.stringify(r) + "\n"); loopEvent(r); }
		judged({ kind: "stale", id: it.id, title: it.title, session: it.session });
		log(`stale: ${it.id} back to brook`);
	}
	await housekeeping(cfg, state, work);
	state["@tick"] = tickStarted;
	if (!dry) saveState(P.state, state, base);
	log(`checked ${sources.length} sources`);
}

/** `wechat.ts check`: exit 0 = OCR reads WeChat. A locked Mac or a closed WeChat is not a broken path. */
const wechatScreenCheck = (): Promise<{ ok: boolean; why: string }> => new Promise(done => {
	const script = join(dirname(fileURLToPath(import.meta.url)), "..", "computer", "wechat.ts");
	execFile(process.execPath, [script, "check"], { timeout: 90_000 }, (e, out, err) => {
		const text = (String(out ?? "").trim() || String(err ?? "").trim()).split("\n").filter(Boolean).at(-1) ?? "";
		if (!e) return done({ ok: true, why: "" });
		// Alarm only on proof the read is broken: a capture whose OCR is not WeChat (privacy cover, wrong window).
		// Anything else (locked Mac, no Automation access for this daemon app, timeout) cannot check: log once, no alarm.
		if (/WeChat screen read is broken/.test(text)) return done({ ok: false, why: `screen read broken (${text.replace(/^\[BLOCKED\] WeChat screen read is broken: /, "").slice(0, 120)})` });
		if (logOnce(`WeChat screen: ${text.slice(0, 60)}`)) log(`WeChat screen: check could not run (${text.slice(0, 120) || `exit ${(e as any).code ?? "?"}${(e as any).killed ? ", timed out" : ""}`})`);
		done({ ok: true, why: "" });
	});
});

/** brook is talking with For you (last 10 min), or For you is still busy / waiting on a handoff for him. */
async function forYouThreadActive(): Promise<boolean> {
	const userAt = brookActiveAt(P.dir);
	if (!userAt) return false;
	let busy = false, openWaits = 0;
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/sessions`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000) });
		busy = !!((res.ok ? await res.json() as any[] : []).find(s => s.id === "pix-foryou")?.busy);
	} catch { /* */ }
	try { openWaits = (JSON.parse(readFileSync(join(homedir(), ".pi/agent/chat/4u/waiting.json"), "utf8")).waits ?? []).filter((w: any) => w.live !== false).length; } catch { /* */ }
	return threadActive({ userAt, busy, openWaits });
}

async function hubPrepare(prompt: string): Promise<boolean> {
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/sessions/pix-foryou/prompt`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ text: prompt, mode: "followUp" }), signal: AbortSignal.timeout(5000) });
		return res.ok;
	} catch { return false; }
}

async function hubAct(id: string, focus: boolean): Promise<boolean | undefined> {
	try {
		const token = readFileSync(remoteTokenPath, "utf8").trim();
		const res = await fetch(`http://127.0.0.1:${remoteDefaultPort}/api/foryou/${encodeURIComponent(id)}/act`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ focus }), signal: AbortSignal.timeout(5000) });
		return res.status === 404 ? false : res.ok ? true : undefined;
	} catch { return undefined; }
}

const [verb, itemId] = process.argv.slice(2);
if (verb === "note") {
	const ok = noteItem(itemId, process.argv.slice(4).join(" "));
	if (!ok) { console.error(`no loop ${itemId} (or empty note)`); process.exit(1); }
	process.exit(0);
}
if (verb === "next") {
	const [button = "", action = "", note, draft] = process.argv.slice(4);
	if (!nextItem(itemId, { button, action, note, draft })) { console.error(`no open loop ${itemId} (or empty button/step)`); process.exit(1); }
	process.exit(0);
}
if (verb === "finished") {
	if (!finishedItem(itemId, process.argv.slice(4).join(" "))) { console.error(`no open loop ${itemId} (or empty summary)`); process.exit(1); }
	process.exit(0);
}
if (verb === "propose-memory-move") {
	// brook 11-08: one Save moves the old memory folder to the hub about-me skill and ~/4u, then removes it.
	const { proposeMemory } = await import("./memory-proposals.ts");
	const p = proposeMemory(P.dir, { by: "pix", why: "brook 11-08: memory lives in the about-me skill and ~/4u; the old folder goes", change: { type: "memory-move", from: join(P.dir, "memory"), to: join(homedir(), "workspace/hub/skills/about-me/private/memory"), rules: join(homedir(), "4u", "AGENTS" + ".md") } });
	console.log(`proposed ${p.id}`);
	process.exit(0);
}
if (verb === "filter-review-at") {
	const at = setScheduleAt(process.argv.slice(3).join(" "));
	if (!at) { console.error('usage: filter-review-at "Mon 09:00" (Shanghai time)'); process.exit(1); }
	console.log(`weekly filter review: ${at}`);
	process.exit(0);
}
if (verb === "done" || verb === "now") {
	if (!(verb === "done" ? doneItem : nowItem)(itemId)) { console.error(`no open loop ${itemId}`); process.exit(1); }
	process.exit(0);
}
if (verb === "open") {
	if (!(await openItem(itemId))) { console.error(`no session for loop ${itemId}`); process.exit(1); }
	process.exit(0);
}
if (verb === "act" || verb === "dismiss" || verb === "later") {
	const focus = process.argv.includes("--focus");
	// Prefer the hub: it can hand the task to a live For you session. Without a hub, act directly.
	const viaHub = verb === "act" ? await hubAct(itemId, focus) : undefined;
	const ok = viaHub ?? (verb === "act" ? !!(await actItem(itemId, { focus })) : dismissItem(itemId));
	if (!ok) { console.error(`no open loop ${itemId}`); process.exit(1); }
	process.exit(0);
}

if (verb === "list") {
	for (const i of readOpen()) console.log(`${i.id}\t${i.status}\t${i.source}\t${i.title}`);
	process.exit(0);
}
// Only a bare run (or flags) starts the daemon loop; a mistyped verb must not hang the caller forever.
if (verb && !verb.startsWith("--")) { console.error(`unknown command: ${verb} (see usage at the top of proactive-daemon.ts)`); process.exit(2); }

const cfg = setup();
if (!cfg.sources.length) { log(`no sources; edit ${P.config}`); process.exit(once ? 0 : 1); }
const fastSec = () => knobSet("foryou.fastSec") ? knob("foryou.fastSec") : Number((cfg as { fastSec?: number }).fastSec ?? 60);
// --fast --once: one fast-lane tick (measure it: node daemon.ts --fast --once --dry-run).
if (process.argv.includes("--fast")) { const t = Date.now(); await tick(cfg, true); log(`fast tick: ${Date.now() - t} ms`); process.exit(0); }
// Loop ticks run one at a time. The docs-comments watch runs alongside (a sweep can take minutes); saveState
// merges by changed keys, and watchDocs never overlaps itself.
let chain: Promise<unknown> = Promise.resolve();
const serial = (f: () => Promise<unknown>) => (chain = chain.then(f, f).catch(e => log(`tick: ${(e as Error).message}`)));
// Docs comments: a new line in the file runs that source at once (no model), so a Pinpoint comment reaches
// For you within seconds; the 60 s fast tick stays as the backup.
if (!once && !dry) for (const src of cfg.sources.filter(s => s.kind === "docs-comments")) {
	const file = docsCommentsFile(src);
	watchDocs(file, () => { log(`docs-comments: watch -> forward (${src.name})`); return tick(cfg, true, [src]).catch(e => log(`docs-comments: ${(e as Error).message}`)); });
}
do {
	await serial(() => tick(cfg));
	if (once) break;
	let nextFast = Date.now() + fastSec() * 1000;
	// While WeChat/DingTalk is blocked, look again every 30 s (one cheap folder listing), so a fix in
	// System Settings takes effect within a minute, with no restart.
	const until = Date.now() + (knobSet("foryou.sweepMin") ? knob("foryou.sweepMin") * 60 : cfg.intervalSec) * 1000;
	while (Date.now() < until) {
		await new Promise(r => setTimeout(r, Math.min(30_000, Math.max(0, until - Date.now(), 0), Math.max(1000, nextFast - Date.now()))));
		if (fastSec() > 0 && Date.now() >= nextFast && until - Date.now() > 20_000) { await serial(() => tick(cfg, true)); nextFast = Date.now() + fastSec() * 1000; }
		if (blockedApps.size && await accessBack()) { log(`access back: ${[...blockedApps].join(", ")}; checking now`); blockedApps.clear(); break; }
	}
} while (true);
