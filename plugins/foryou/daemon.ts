#!/usr/bin/env node
// 4u daemon (brook 11-20): one round every config.intervalSec (default 600 s): read every source, one model call with all
// new messages + every open item -> add / merge / update / close on foryou.db (db.ts). Rounds are logged in the db.
// Usage: node plugins/foryou/daemon.ts [--once] [--dry-run]
//        node plugins/foryou/daemon.ts list | db | update <id> <text> | remove <id> [why] | filter-review-at "<when>"
import { runParity } from "../../state/parity.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { remoteDefaultPort, remoteTokenPath } from "../core/hub-paths.ts";
import { pageBack, newSince, firstSeen, defaultConfig, trackHealth, healthSummary, silentSources, sourceKind, paths, sourceKey, type Config, type Msg, type Source } from "./proactive.ts";
import { memoryDir, memoryForPrompt } from "./proactive-memory.ts";
import { readCacheLine } from "../core/cache-watch.ts";
import { markReviewed, readSchedule, reviewDue as weeklyDue, setScheduleAt, weekCard, weekClosed, weekSummary } from "./filter-review.ts";
import { ensureUnlocked } from "./unlock.ts";
import { readRules } from "./filtered.ts";
import { addLive, clearClosed, commentPrint, repliedSince } from "./live-strip.ts";
import { adapterFor, autoQuitApps, magicQuitList, dingLooksStale, dingNewest, dingSyncedAt, expandSources } from "./proactive-sources.ts";
import { probeApp } from "./access.ts";
import { checkGmailAuth, gmailProblem } from "./gmail-health.ts";
import { modelErrorStreak, askWithFallback, FALLBACK_MODEL, quotaProblem, takeBudget, BATCH_BUDGET } from "./model-call.ts";
import { addItem, listItems, removeItem, updateItem } from "./items.ts";
import { DEFAULT_WORK_GROUPS, fetchStreak, meetingsForBrook, wechatGroupMuted } from "./source-rules.ts";
import { activeLines, sourceLine, endRound, expireItems, itemMessages, recentClosed, getCursor, getMeta, healthState, lastRounds, openItems, prune, saveHealth, seenByKind, setCursor, setMeta, setRoundTrace, sourceFailed, sourceOk, sourceRows, staleSources, startRound } from "./db.ts";
import { feedbackForPrompt } from "./filter-log.ts";
import { migrate1120 } from "./migrate-1120.ts";
import { applyRound, parseRound, promptHash, readPromptTemplate, roundPrompt, type Batch } from "./round.ts";

const P = paths();
const once = process.argv.includes("--once");
const dry = process.argv.includes("--dry-run");
const pixAnthropic = join(dirname(fileURLToPath(import.meta.url)), "..", "pix-anthropic", "index.ts");
// brook 12-02: pix-codex reads and refreshes the ~/.codex login per call; Pi's own openai-codex copy went stale and failed every round.
const pixCodex = join(dirname(fileURLToPath(import.meta.url)), "..", "pix-codex", "index.ts");
/** A repeating error is logged when it starts and when it changes, not every round. */
const lastErr = new Map<string, string>();
/** Apps whose data was blocked last round (lost Full Disk Access); rechecked every 30 s until readable. */
// Gmail login: checked at most hourly; a failure is one stable health entry.
let gmail = { at: 0, state: "ok" as Awaited<ReturnType<typeof checkGmailAuth>>, since: "" };
const blockedApps = new Set<"wechat" | "dingtalk">();
const accessBack = async () => { for (const a of blockedApps) if (await probeApp(a) !== "ok") return false; return true; };
const logOnce = (s: string) => { const k = s.split(":")[0]; if (lastErr.get(k) === s) return false; lastErr.set(k, s); return true; };
// brook 11-20: one log, daemon.log. launchd's stdout goes to /dev/null, so lines are not written twice.
const log = (s: string) => { const line = `[${new Date().toISOString()}] ${s}\n`; if (process.stdout.isTTY) process.stdout.write(line); try { appendFileSync(P.log, line); } catch { /* */ } };
const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return d; } };

function setup(): Config {
	mkdirSync(P.dir, { recursive: true });
	if (!existsSync(P.config)) writeFileSync(P.config, JSON.stringify(defaultConfig, null, 2));
	const m = migrate1120(P.dir);
	if (m) log(`migrated to the minimal model: ${m.cursors} cursors; ${m.moved.length} old files -> ${m.legacy ?? "(none)"}`);
	return { ...defaultConfig, ...readJson(P.config, {}) };
}

/** One tool-less, sessionless model call through Pi, so any provider Pi is logged into works. */
async function ask(prompt: string, model: string): Promise<string> {
	const ext = model.startsWith("pix-anthropic/") ? ["-e", pixAnthropic] : model.startsWith("pix-codex/") ? ["-e", pixCodex] : [];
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
/** Weekly review card, and once a day the prune (messages 30 d, round prompt/raw 30 d, rounds 90 d). */
async function housekeeping(_cfg: Config) {
	const now = Date.now();
	// Weekly filter review (brook 11-08): one card per week at the time he picked.
	const fr = readSchedule();
	const open = openItems(P.dir).some(i => i.source_key === "foryou:filter-review");
	if (weeklyDue(fr, now) && !open) { const w = weekSummary();
		{ const c = weekCard(w, weekClosed(P.dir), readCacheLine()); addItem({ text: c.title, source: c.source, sourceKey: c.sourceKey }); } markReviewed(); log(`weekly review: ${w.length} chats`); }
	if (now - Date.parse(getMeta("prune", P.dir) ?? "0") > DAY) {
		const r = prune(P.dir, now); setMeta("prune", new Date(now).toISOString(), P.dir);
		if (r.messages || r.traces || r.rounds) log(`prune: ${r.messages} messages, ${r.traces} round traces, ${r.rounds} rounds`);
	}
}

/** brook 11-12: 2 wechat-cli fetch errors in a row on one chat raise one alert (a strip row); a good read resets. */
function wechatFetch(src: Source, ok: boolean) {
	let streaks: Record<string, number> = {}; try { streaks = JSON.parse(getMeta("wechat_errors", P.dir) ?? "{}"); } catch { /* */ }
	const r = fetchStreak(streaks, src.id, ok);
	if (!dry) setMeta("wechat_errors", JSON.stringify(r.streaks), P.dir);
	if (r.alert && !dry) { addLive(P.dir, { source: src.name, sourceKey: `alert:${sourceKey(src)}`, why: `WeChat: reading ${src.name.replace(/^WeChat: /, "")} failed twice in a row; its messages are not seen` }); log(`alert: ${src.name} fetch failed twice`); }
}

/** brook 12-02: the same model error 3 rounds in a row raises one 4u alert instead of failing silently for hours. */
function modelAlert(error: string | undefined) {
	let prev; try { prev = JSON.parse(getMeta("model_error", P.dir) ?? "null") ?? undefined; } catch { /* */ }
	const r = modelErrorStreak(prev, error);
	if (dry) return;
	setMeta("model_error", JSON.stringify(r.streak ?? null), P.dir);
	if (r.alert) { addLive(P.dir, { source: "4u", sourceKey: "alert:4u-model", why: `4u: the model step failed 3 rounds in a row, no cards are made: ${error!.slice(0, 160)}` }); log("alert: 4u model failed 3 rounds in a row"); }
}

type Doc = Msg & { resolved?: boolean; test?: boolean };
/** Per batch, at most this many new messages and context lines go into the round's one prompt. */
const MAX_FRESH = 30, MAX_CONTEXT = 5;

/** brook 11-20: the one path. Read every source, one model call with all new messages + open items, apply, log the round. */
async function tick(cfg: Config) {
	// brook 11-20: cursors are foryou.db sources rows; a dry run reads them and writes nothing.
	const tickStarted = new Date().toISOString(), lastTick = getMeta("tick", P.dir);
	const rid = dry ? 0 : startRound();
	{ const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10); if (getMeta("parity_day", P.dir) !== day) { try { runParity(); } catch { /* next tick */ } if (!dry) setMeta("parity_day", day, P.dir); } }
	const failed: { source: string; error: string }[] = [], fine: string[] = [];
	let sources = cfg.sources;
	try {
		if (!dry && cfg.sources.some(x => /wechat|dingtalk/i.test(x.kind))) { const u = await ensureUnlocked(); if (u !== "open") log(`mac: ${u}`); }
		sources = await expandSources(cfg.sources, {
			onSuccess: src => fine.push(src.name),
			onError: (src, e) => { failed.push({ source: src.name, error: e.message }); if (!dry) sourceFailed(sourceKey(src), src.name, e.message); if (logOnce(`${src.name}: ${e.message}`)) log(`${src.name}: expand error ${e.message}`); },
		});
	} catch (e) { log(`expand sources: ${(e as Error).message}`); failed.push({ source: "expand sources", error: (e as Error).message }); sources = cfg.sources.filter(s => !adapterFor(s).expand); }
	const batches: Batch[] = [], marks: { key: string; mark: () => void }[] = [];
	const optIn = (cfg as { wechatWorkGroups?: string[] }).wechatWorkGroups ?? DEFAULT_WORK_GROUPS, rules = readRules(P.dir);
	let msgsRead = 0, sourcesRead = 0;
	for (const src of sources) {
		const key = sourceKey(src), me = String(src.me ?? cfg.me);
		try {
			const adapter = adapterFor(src);
			let msgs: Msg[];
			try { msgs = await adapter.fetch(src); }
			catch (e) { if (src.kind === "wechat") wechatFetch(src, false); throw e; }
			if (src.kind === "wechat") wechatFetch(src, true);
			sourcesRead++; fine.push(src.name); if (!dry) sourceOk(key, src.name);
			const cur = getCursor(key, P.dir);
			if (cur.id && !src.always) {
				const r = await pageBack(msgs, cur.id, cur.time, adapter.fetchN && (n => adapter.fetchN!(src, n)));
				if (r.msgs !== msgs) log(`${src.name}: paged back to ${r.msgs.length} msgs to reach the cursor`);
				msgs = r.msgs;
				if (r.gap) log(`${src.name}: gap ${r.gap.from} to ${r.gap.to}`);
			}
			const last = msgs.at(-1)?.id;
			const mark = () => { if (last && !dry) setCursor(key, { id: last, time: msgs.at(-1)!.time }, P.dir, src.name); };
			if (!cur.id && !src.always) {
				const { cursor } = firstSeen(msgs, lastTick, -new Date().getTimezoneOffset() / 60);
				if (cursor.id === last || !last) { mark(); log(`${src.name}: cursor set (${msgs.length} msgs)`); continue; }
				cur.id = cursor.id; cur.time = cursor.time;
			}
			// His own reply after a row's ask closes that row (no model needed to see he answered).
			if (!dry && !src.always && repliedSince(msgs, key, me, P.dir)) log(`list: ${src.name} closed (brook replied)`);
			let fresh: Msg[], context: Msg[] = [];
			if (src.always) {
				// Docs comments fold into the round: new = id+status+text changed since last seen; resolved ones close their row.
				const openIds = new Set((msgs as Doc[]).filter(m => !m.resolved).map(m => m.id));
				if (!dry && clearClosed(key, r => openIds.has(r), P.dir)) log(`list: ${src.name} closed (comments resolved)`);
				let seen: Record<string, string> = {}; try { seen = JSON.parse(cur.seen ?? "{}"); } catch { /* */ }
				fresh = (msgs as Doc[]).filter(m => seen[m.id] !== commentPrint(m) && !m.resolved && !m.test);
				const next = JSON.stringify(Object.fromEntries((msgs as Doc[]).map(m => [m.id, commentPrint(m)])));
				marks.push({ key, mark: () => { if (!dry) setCursor(key, { seen: next }, P.dir, src.name); } });
			} else {
				fresh = newSince(msgs, cur.id, cur.time);
				context = msgs.slice(0, msgs.length - fresh.length).slice(-MAX_CONTEXT);
				if (src.kind === "feishu-meeting") fresh = meetingsForBrook(fresh);
				// brook's own rules, before the model: a muted chat, or a WeChat group not on the work list.
				if (rules[key] === "mute" || wechatGroupMuted(src, optIn)) fresh = [];
				marks.push({ key, mark });
			}
			msgsRead += fresh.length;
			if (fresh.length) batches.push({ source: src.name, sourceKey: key, ...(src.chat ? { chat: String(src.chat) } : {}), fresh: fresh.slice(-MAX_FRESH), context, ...(sourceLine(key, P.dir) ? { line: sourceLine(key, P.dir) } : {}), ...(src.always ? { verb: "do" as const } : {}) });
		} catch (e) { failed.push({ source: src.name, error: (e as Error).message }); if (!dry) sourceFailed(key, src.name, (e as Error).message); if (logOnce(`${src.name}: ${(e as Error).message}`)) log(`${src.name}: error ${(e as Error).message}`); }
	}
	// brook 11-20: items whose model-set expiry passed close as 'expired' (brook/session items have none).
	if (!dry) { const gone = expireItems(P.dir); if (gone.length) log(`list: expired ${gone.join(", ")}`); }
	// The one model call.
	let counts: { added: number; merged: number; closed: number; passed: number; dropped: number } = { added: 0, merged: 0, closed: 0, passed: 0, dropped: 0 }, modelMs = 0, promptChars = 0, ok = true;
	// brook 12-02: after an outage the backlog (857 msgs, 104k chars) timed out every call. A round sends normal-size
	// chats only; the rest keep their cursors and go in the next rounds.
	const { later } = takeBudget(batches, BATCH_BUDGET), deferred = new Set(later.map(b => b.sourceKey));
	if (later.length) { batches.splice(0, batches.length, ...batches.filter(b => !deferred.has(b.sourceKey))); log(`round: backlog, ${later.length} chats wait for the next rounds`); }
	if (batches.length) {
		const open = openItems(P.dir);
		const allMsgs = batches.flatMap(b => [...b.context, ...b.fresh]);
		const memory = existsSync(memoryDir(P.dir)) ? memoryForPrompt(P.dir, { msgs: allMsgs, extra: open.map(i => i.title).join("\n") }) : "";
		const feedback = [...new Set(batches.map(b => feedbackForPrompt(b.sourceKey, P.dir, 3)).filter(Boolean))].join("\n").slice(0, 2000);
		const template = readPromptTemplate(P.dir), hash = promptHash(template);
		const prompt = roundPrompt({ me: cfg.me, memory, batches, open, now: new Date().toString(), template, closed: recentClosed(30, P.dir), lastMsgs: id => itemMessages(id, 3, P.dir),
			lines: activeLines(P.dir), closedOfLine: l => recentClosed(5, P.dir, undefined, l), ...(feedback ? { feedback } : {}) });
		promptChars = prompt.length;
		const t0 = Date.now(); let raw = "";
		try { raw = await judgeAsk(prompt, cfg); fine.push("model"); }
		catch (e) { ok = false; failed.push({ source: "model", error: (e as Error).message }); log(`round: model failed, cursors kept for the next round: ${(e as Error).message.slice(0, 200)}`); }
		modelMs = Date.now() - t0;
		modelAlert(failed.find(f => f.source === "model")?.error);
		// An empty or unparseable reply is retried once (a model hiccup, not a verdict).
		if (ok && !parseRound(raw)) { log(`round: unparseable reply (${raw.trim().slice(0, 80) || "empty"}), asking once more`); try { raw = await judgeAsk(prompt, cfg); } catch (e) { log(`round: retry failed: ${(e as Error).message.slice(0, 200)}`); } modelMs = Date.now() - t0; }
		const v = ok ? parseRound(raw) : undefined;
		if (ok && !v) { ok = false; failed.push({ source: "model", error: `bad reply: ${raw.slice(0, 200)}` }); log(`round: bad model reply: ${raw.slice(0, 160)}`); }
		if (!dry) setRoundTrace(rid, { prompt, raw, promptHash: hash }, P.dir);
		if (v && dry) log(`round (dry): ${JSON.stringify(v)}`);
		if (v && !dry) { const r = applyRound(v, batches, rid, P.dir); counts = r; setRoundTrace(rid, { lines: r.lineOps }, P.dir); if (r.lineOps.length) log(`lines: ${r.lineOps.map(o => o.op).join(", ")}`); }
	}
	if (ok) for (const m of marks) if (!deferred.has(m.key)) m.mark();
	log(`round ${rid}: ${sourcesRead} sources, ${msgsRead} new msgs, ${batches.length} chats -> +${counts.added} merged ${counts.merged} closed ${counts.closed}${failed.length ? `, ${failed.length} errors` : ""}`);
	if (!dry) {
		const next = trackHealth(healthState(P.dir), failed.filter((f, i, a) => a.findIndex(x => x.source === f.source) === i), fine, new Date().toISOString(), sources.map(s => s.name));
		const byName = new Map(sources.map(x => [x.name, sourceKey(x)]));
		saveHealth(next, n => byName.get(n) ?? `name:${n}`, P.dir);
		const at = new Date().toISOString(), seen = seenByKind(sourceKind, P.dir);
		const kinds = [...new Set(cfg.sources.map(s => sourceKind(s.name)).filter(Boolean))];
		for (const k of kinds) seen[k] ??= at;
		const dingStale = dingLooksStale(dingNewest.at, dingSyncedAt()) ? [{ text: `DingTalk: newest message is ${Math.round((Date.now() - Date.parse(dingNewest.at)) / 3_600_000)} h old (app closed or not syncing?)`, since: dingNewest.at }] : [];
		if (dingNewest.launched) { log("DingTalk was not running: started it (open -ga DingTalk)"); dingNewest.launched = false; }
		if (Date.now() - gmail.at > 3_600_000) { const st = await checkGmailAuth(); gmail = { at: Date.now(), state: st === "unknown" ? gmail.state : st, since: st === "ok" ? "" : gmail.since || at }; }
		const quitters = autoQuitApps(await magicQuitList()).map(a => ({ text: `MagicQuit quits ${a} after idling; 4u misses its messages. Turn it off for ${a} in MagicQuit.`, since: at }));
		const problems = [...healthSummary(next), ...staleSources(P.dir), ...silentSources(seen, kinds, Date.now(), 6), ...dingStale, ...quitters, ...gmailProblem(gmail.state, gmail.since), ...quotaProblem(quota)];
		blockedApps.clear();
		for (const f of failed) if (/lost Full Disk Access/.test(f.error)) blockedApps.add(f.source.startsWith("WeChat") ? "wechat" : "dingtalk");
		const prevProblems = lastRounds(2, P.dir).find(r => r.id !== rid)?.problems ?? [];
		if (JSON.stringify(problems) !== JSON.stringify(prevProblems)) log(`health: ${problems.map(p => p.text).join("; ") || "all fine"}`);
		setRoundTrace(rid, { problems }, P.dir);
		await housekeeping(cfg);
		setMeta("tick", tickStarted, P.dir);
		endRound(rid, { sources_read: sourcesRead, msgs_read: msgsRead, items_open: openItems(P.dir).length, errors: failed, model: batches.length ? cfg.model : "", model_ms: modelMs, prompt_chars: promptChars, ...counts });
	}
	return { ok, failed };
}

const [verb, itemId] = process.argv.slice(2);
// brook 11-10: flat items. update <id> <text>, remove <id> <why>; old note/finished/done/dismiss map onto them.
if (verb === "update" || verb === "note") {
	if (!updateItem(itemId, process.argv.slice(4).join(" "))) { console.error(`no item ${itemId} (or empty text)`); process.exit(1); }
	process.exit(0);
}
if (verb === "remove" || verb === "finished" || verb === "done" || verb === "dismiss") {
	if (!removeItem(itemId, process.argv.slice(4).join(" ") || verb)) { console.error(`no item ${itemId}`); process.exit(1); }
	process.exit(0);
}
if (verb === "filter-review-at") {
	const at = setScheduleAt(process.argv.slice(3).join(" "));
	if (!at) { console.error('usage: filter-review-at "Mon 09:00" (Shanghai time)'); process.exit(1); }
	console.log(`weekly filter review: ${at}`);
	process.exit(0);
}
if (verb === "list") {
	for (const i of listItems()) console.log(`${i.id}\t${i.source}\t${i.text}`);
	process.exit(0);
}
// brook 11-20: `pix db`: open items, the last rounds, and each source's last good read.
if (verb === "db") {
	const ago = (t?: string | null) => t ? `${Math.round((Date.now() - Date.parse(t)) / 60_000)} min ago` : "never";
	const open = openItems();
	console.log(`Open items (${open.length})`);
	for (const i of open) console.log(`  ${i.id}  ${i.created.slice(5, 16).replace("T", " ")}  ${i.urgency ? "! " : ""}${i.title}  (${i.source})`);
	console.log("\nLast rounds");
	for (const r of lastRounds(8)) console.log(`  #${r.id} ${String(r.started).slice(5, 16).replace("T", " ")}${r.dry ? " dry" : ""}  sources ${r.sources_read ?? "-"}  msgs ${r.msgs_read ?? "-"}  pass ${r.passed ?? "-"} drop ${r.dropped ?? "-"}  +${r.added ?? 0} merged ${r.merged ?? 0} closed ${r.closed ?? 0}  open ${r.items_open ?? "-"}  model ${r.model_ms ?? 0} ms  errors ${r.errors.length}`);
	console.log("\nSources (last good read)");
	for (const s of sourceRows()) console.log(`  ${ago(s.last_ok).padEnd(16)} ${s.name}${s.error_at && (!s.last_ok || s.last_ok < s.error_at) ? `  FAILING: ${s.last_error}` : ""}`);
	process.exit(0);
}
// Only a bare run (or flags) starts the daemon loop; a mistyped verb must not hang the caller forever.
if (verb && !verb.startsWith("--")) { console.error(`unknown command: ${verb} (see usage at the top of proactive-daemon.ts)`); process.exit(2); }

const cfg = setup();
if (!cfg.sources.length) { log(`no sources; edit ${P.config}`); process.exit(once ? 0 : 1); }
// brook 11-20: one knob, config intervalSec (default 600): one round, then wait. While WeChat/DingTalk is blocked,
// look every 30 s so a fix in System Settings takes effect without waiting for the round.
const every = Math.max(60, Number(cfg.intervalSec) || 600) * 1000;
do {
	try { await tick(cfg); } catch (e) { log(`round: ${(e as Error).stack ?? (e as Error).message}`); }
	if (once) break;
	const until = Date.now() + every;
	while (Date.now() < until) {
		await new Promise(r => setTimeout(r, Math.min(30_000, Math.max(1000, until - Date.now()))));
		if (blockedApps.size && await accessBack()) { log(`access back: ${[...blockedApps].join(", ")}; checking now`); blockedApps.clear(); break; }
	}
} while (true);
