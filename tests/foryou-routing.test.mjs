// @area 4u @speed fast
// 4u redesign: memory cards, work context + "to" routing, job cards (nothing runs without brook's tap),
// the daily pile check, and the judgment log.
import assert from "node:assert/strict";
import test from "node:test";
import * as __m8 from "../plugins/foryou/hub.ts";
const { forYouHub, forYouRelayAllowed } = __m8;
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgePrompt, parseInbox, parsePile, parseVerdict, pilePrompt, publicItem } from "../plugins/foryou/proactive.ts";
import { applyCardEdits, cardName, listCards, memoryForPrompt, readIndex, relevantCards } from "../plugins/foryou/proactive-memory.ts";
import * as __m9 from "../plugins/foryou/proactive-store.ts";
const { answerCard, cardChoices, currentCard, sendTargets, suggestItem } = __m9;
import register, * as __fy from "../plugins/foryou/index.ts";
const { CARD_ALL, CARD_ELSE, CARD_NO, choiceLabel } = __fy;

const loop = (id, extra = {}) => ({ id, at: "2026-10-09T08:34:00Z", title: `Loop ${id}`, why: "W", action: "Switch loader", refs: [], source: "Noel", sourceKey: "feishu:a", howToRead: "", status: "pending", ...extra });
const tmp = (...items) => { const d = mkdtempSync(join(tmpdir(), "pix-fy-")); writeFileSync(join(d, "inbox.jsonl"), items.map(i => JSON.stringify(i)).join("\n") + (items.length ? "\n" : "")); return d; };

test("memory: the judge gets the index plus only the cards the messages touch", () => {
	const d = tmp();
	applyCardEdits(d, [{ card: "people/Noel", add: ["data sources"], remove: [] }, { card: "people/Parker", add: ["design lead"], remove: [] }]);
	const msgs = [{ id: "1", time: "", sender: "Noel", text: "doc is ready" }];
	assert.deepEqual(relevantCards(listCards(d), { msgs }).map(c => c.name), ["people/Noel"]);
	const m = memoryForPrompt(d, { msgs });
	assert.match(m, /### Person Noel/); // brook 11-10: the list is "People"
	assert.doesNotMatch(m, /### Person Parker/);
	assert.match(m, /## People[^\n]*\n[\s\S]*- Parker: .*design lead/, "the index still lists every person");
});

test("memory: card edits are dated and sourced, dedupe, remove by text, and reject unsafe names", () => {
	const d = tmp();
	const now = new Date("2026-10-12T10:00:00Z");
	let ch = applyCardEdits(d, [{ card: "people/newsapp", add: ["Live Arena demo is the goal", "Live Arena demo is the goal"], remove: [] }], { source: "新闻群", now });
	assert.deepEqual(ch[0].added, ["- 2026-10-12: Live Arena demo is the goal (from 新闻群)"]);
	ch = applyCardEdits(d, [{ card: "people/newsapp", add: ["Live Arena demo is the goal"], remove: [] }]);
	assert.equal(ch.length, 0, "same fact again is not added");
	ch = applyCardEdits(d, [{ card: "people/newsapp", add: [], remove: ["Live Arena demo is the goal"] }]);
	assert.equal(ch[0].removed.length, 1);
	assert.equal(cardName("../etc/passwd"), undefined);
	assert.equal(cardName("people/../../x"), "people/x");
	assert.equal(cardName("notes/x"), undefined);
});

test("judge: sees what brook is working on, may route a loop to a session, and edits cards", () => {
	const p = judgePrompt({ me: "brook", memory: "", source: { kind: "feishu", id: "c", name: "G" }, context: [], fresh: [], pending: [], now: "n", cards: true,
		work: [{ id: "s1", name: "backtest", cwd: "/nd", busy: true, todo: "Switch loader to fmp", preview: "running" }] });
	assert.match(p, /id=s1 "backtest" in \/nd \(busy\); doing: Switch loader to fmp; last: running/);
	assert.match(p, /"to": "session id or omit"/);
	assert.match(p, /"cards": \[\{"card": "people\/Noel"/);
	const v = parseVerdict(JSON.stringify({ alerts: [{ title: "Use fmp doc", for: "project", evidence: "Noel delivered", to: "s1" }, { title: "Bad", for: "me", evidence: "x", to: "../x" }], cards: [{ card: "people/Noel", add: ["fmp doc done"] }, { card: "x", add: [] }] }));
	assert.equal(v.alerts[0].to, "s1");
	assert.equal(v.alerts[1].to, undefined, "unsafe session id dropped");
	assert.deepEqual(v.cards, [{ card: "people/Noel", add: ["fmp doc done"], remove: [] }]);
});



test("pile check: closes and merges only open loops it names", () => {
	const open = new Set(["a", "b", "c"]);
	const p = pilePrompt({ me: "brook", memory: "", open: [loop("a"), loop("b")], now: "n" });
	assert.match(p, /id=a: Loop a[\s\S]*created 2026-10-09/);
	const v = parsePile('ok {"close":[{"id":"a","why":"old"},{"id":"zz"}],"merge":[{"keep":"b","drop":"c","why":"same"},{"keep":"b","drop":"b"}]}', open);
	assert.deepEqual(v, { close: [{ id: "a", why: "old" }], merge: [{ keep: "b", drop: "c", why: "same" }], route: [], choices: [] });
	assert.deepEqual(parsePile("nonsense", open), { close: [], merge: [], route: [], choices: [] });
	// Existing loops can be routed to a live session (card), but never a closed one or an unknown session.
	const r = parsePile('{"close":[{"id":"a"}],"route":[{"id":"b","to":"s1"},{"id":"a","to":"s1"},{"id":"c","to":"zz"}]}', open, new Set(["s1"]));
	assert.deepEqual(r.route, [{ id: "b", to: "s1", why: "" }]);
	assert.match(pilePrompt({ me: "b", memory: "", open: [loop("a")], now: "n", work: [{ id: "s1", name: "mango", cwd: "/m" }] }), /id=s1 "mango" in \/m[\s\S]*"route"/);
});

function fakePi() {
	const handlers = {}, sent = [], deliveries = [];
	const commands = {}, renderers = {}, custom = [];
	return { handlers, sent, deliveries, commands, renderers, custom, registerTool() {}, registerShortcut: (k, c) => { commands[k] = c; }, registerCommand: (k, c) => { commands['/' + k] = c; }, registerMessageRenderer: (t, r) => { renderers[t] = r; }, registerMarkdownTransformer: f => { renderers.md = f; }, sendMessage: (m, o) => custom.push([m, o]), getActiveTools: () => [], setActiveTools() {}, on: (e, h) => { (handlers[e] ??= []).push(h); }, sendUserMessage: (m, options) => { sent.push(m); deliveries.push(options); } };
}
const macCtx = (id, picks, notes = [], widgets = []) => ({ mode: "tui", hasUI: true, cwd: "/nd", isIdle: () => true, sessionManager: { getSessionId: () => id },
	ui: { select: async (title, options) => (notes.push({ title, options }), (p => typeof p === "function" ? p(options) : p)(picks.shift())), input: async () => picks.shift(), notify: m => notes.push(m), setWidget: (k, v) => widgets.push([k, typeof v === "function" ? v({ requestRender() {} }, { fg: (_c, t) => t }).render(72) : v]), setEditorText(t) { this.editor = t; } } });
/** brook presses Enter on whatever a pick put in his input (brook 11-03: picks fill the input, never send). */
const sendEditor = async (pi, ctx, text = ctx.ui.editor) => { ctx.ui.editor = ""; for (const h of pi.handlers.input) { const r = await h({ text, source: "interactive" }, ctx); if (r?.action === "handled") return r; } };
/** brook answers the card on the Mac: /card opens the picker (it never pops up by itself). */
const cardCmd = (pi, ctx) => pi.commands["super+shift+y"].handler(ctx);



test("judgment log: weekly prune keeps the last 30 days and unreadable lines", async () => {
	const { pruneLog } = await import("../plugins/foryou/proactive.ts");
	const now = Date.parse("2026-10-12T00:00:00Z");
	const text = [{ at: "2026-08-01T00:00:00Z", kind: "judge" }, { at: "2026-10-01T00:00:00Z", kind: "error" }].map(x => JSON.stringify(x)).join("\n") + "\nnot json\n";
	assert.equal(pruneLog(text, now), JSON.stringify({ at: "2026-10-01T00:00:00Z", kind: "error" }) + "\nnot json\n");
});


test("regression: the pile check sees each loop's latest progress, so it can close finished ones", () => {
	const p = pilePrompt({ me: "b", memory: "", open: [loop("a", { note: "- 2026-10-10: old\n- 2026-10-11: Submitted and verified" })], now: "n" });
	assert.match(p, /latest progress: - 2026-10-11: Submitted and verified/);
	assert.match(p, /says the work is finished[\s\S]*close it/);
});


test("health: a source failing 3 checks in a row shows in 4u; one success clears it", async () => {
	const { trackHealth, healthSummary, problemText } = await import("../plugins/foryou/proactive.ts");
	const { forYouView } = await import("../plugins/foryou/proactive-store.ts");
	assert.equal(problemText('error: {"type":"authentication","subtype":"token_invalid"}'), "login expired");
	let st = {};
	for (let i = 0; i < 2; i++) st = trackHealth(st, [{ source: "薛凯", error: "token_invalid" }, { source: "Noel", error: "token_invalid" }], [], `t${i}`);
	assert.deepEqual(healthSummary(st), [], "a blip is not shown");
	st = trackHealth(st, [{ source: "薛凯", error: "token_invalid" }, { source: "Noel", error: "token_invalid" }], [], "t2");
	assert.deepEqual(healthSummary(st), [{ text: "Feishu: login expired (2 chats)", since: "t0" }]);
	st = trackHealth(st, [], ["薛凯", "Noel"], "t3");
	assert.deepEqual(healthSummary(st), []);
	const d = tmp();
	writeFileSync(join(d, "health.json"), JSON.stringify({ problems: [{ text: "Feishu: login expired (2 chats)", since: "t0" }] }));
	assert.deepEqual(forYouView(d).problems, [{ text: "Feishu: login expired (2 chats)", since: "t0" }]);
});


const inbox = d => parseInbox(readFileSync(join(d, "inbox.jsonl"), "utf8"));
const live = [{ id: "pix-foryou", name: "4u", cwd: "/h" }, { id: "s1", name: "backtest", cwd: "/w/nd" }, { id: "s2", name: "mango", cwd: "/w/other" }, { id: "s3", name: "pix", cwd: "/w/pix" }];










test("pile check writes specific buttons for old loops that have none, and the prompt shows what each loop is about", async () => {
	const { pilePrompt, parsePile } = await import("../plugins/foryou/proactive.ts");
	const p = pilePrompt({ me: "b", memory: "", now: "n", open: [loop("a", { why: "fake coins", action: "ask 王", choices: [{ label: "X", run: "here" }] }), loop("b")] });
	assert.match(p, /why: fake coins\n  next: ask 王\n  choices: X \(here\)/);
	assert.match(p, /never a generic set/);
	const v = parsePile(JSON.stringify({ choices: [{ id: "b", choices: [{ label: "Ask 王", run: "here" }, { label: "bad", run: "../" }] }, { id: "zz", choices: [{ label: "x", run: "here" }] }] }), new Set(["a", "b"]));
	assert.deepEqual(v.choices, [{ id: "b", choices: [{ label: "Ask 王", run: "here" }] }]);
});





test("Mac transcript: Pix's loop prompt is stored as a folded pix-loop message; the model still gets the full text", async () => {
	const { actPrompt } = await import("../plugins/foryou/proactive.ts");
	const pi = fakePi();
	register(pi, { dir: tmp(), sessions: async () => [], cardPollMs: 60_000 });
	const text = `brook tapped "Draft reply" on loop a. Do it here.\n\n${actPrompt(loop("a", { title: "确认是否加入这两个" }), "/tmp/p")}`;
	const r = await pi.handlers.input[0]({ type: "input", text, source: "extension" });
	assert.equal(r.action, "handled");
	const [m, o] = pi.custom[0];
	assert.equal(m.customType, "pix-loop"); assert.equal(m.content, text); assert.deepEqual(m.details, { title: "确认是否加入这两个", you: "Draft reply" });
	assert.equal(o.triggerTurn, true);
	assert.equal((await pi.handlers.input[0]({ type: "input", text: "hello", source: "extension" })).action, "continue");
	assert.equal((await pi.handlers.input[0]({ type: "input", text, source: "interactive" })).action, "continue", "brook's own typing is never touched");
	const theme = { fg: (_c, t) => t, bold: t => t, bg: (_c, t) => t };
	const lines = pi.renderers["pix-loop"](m, { expanded: false, outputPad: 0 }, theme).render(80).join("\n");
	assert.match(lines, /↳ loop 确认是否加入这两个, you: Draft reply/); assert.doesNotMatch(lines, /proactive-daemon/);
});


test("regression: after the agent asks something, a short reply like 'done' goes to the agent, not the card", async () => {
	const d = tmp(loop("a"));
	const pi = fakePi(), answers = [];
	register(pi, { dir: d, sessions: async () => live, answer: async (id, body) => (answers.push([id, body]), "ok"), cardPollMs: 60_000 });
	const ctx = macCtx("pix-foryou", []);
	for (const h of pi.handlers.session_start) await h({}, ctx);
	await new Promise(r => setTimeout(r, 20));
	for (const h of pi.handlers.agent_end) await h({ messages: [] }, ctx);
	assert.equal((await pi.handlers.input[0]({ type: "input", text: "done", source: "interactive" }, ctx)).action, "continue");
	assert.deepEqual(answers, []);
});

test("Mac: old loop prompts stored as plain user messages are folded when drawn", async () => {
	const { actPrompt } = await import("../plugins/foryou/proactive.ts");
	const pi = fakePi();
	register(pi, { dir: tmp(), sessions: async () => [], cardPollMs: 60_000 });
	const md = `brook answered loop a with his own instruction. Do this instead of the suggested step:\nlatter\n\n(The loop, for context:)\n${actPrompt(loop("a", { title: "确认是否加入这两个" }), "/tmp/p")}`;
	assert.equal(pi.renderers.md(md, { messageType: "user" }), "↳ loop **确认是否加入这两个**, you: latter");
	assert.equal(pi.renderers.md("hello", { messageType: "user" }), "hello");
	assert.equal(pi.renderers.md(md, { messageType: "assistant" }), md);
});

test("Otty sidebar: the 4u tab shows the hand icon while a card waits, and clears when none", async () => {
	const d = tmp(loop("a"));
	const pi = fakePi(), badges = [];
	register(pi, { dir: d, sessions: async () => [], answer: async () => "ok", cardPollMs: 60_000, badge: w => badges.push(w) });
	const ctx = macCtx("pix-foryou", []);
	await pi.handlers.agent_end[0]({}, ctx); await new Promise(r => setTimeout(r, 20));
	await pi.handlers.agent_end[0]({}, ctx); await new Promise(r => setTimeout(r, 20));
	assert.deepEqual(badges, [true], "set once, not on every check");
	writeFileSync(join(d, "inbox.jsonl"), "");
	await pi.handlers.agent_end[0]({}, ctx); await new Promise(r => setTimeout(r, 20));
	assert.deepEqual(badges, [true, false]);
	const { ottyBadge } = await import("../plugins/foryou/index.ts");
	const calls = []; ottyBadge(true, (c, a) => calls.push([c, ...a]), "1a2b"); ottyBadge(false, (c, a) => calls.push([c, ...a]), "p_1a2b");
	assert.deepEqual(calls, [["otty", "pane", "badge", "p_1a2b", "--kind", "awaiting-input"], ["otty", "pane", "badge", "p_1a2b", "--clear"]]);
});






test("regression: the judge is told to close a loop brook already answered himself, and not to re-alert a repeat ask", async () => {
	const { judgePrompt } = await import("../plugins/foryou/proactive.ts");
	const p = judgePrompt({ me: "王小明", memory: "", source: { kind: "feishu", id: "x", name: "G" }, context: [], fresh: [{ id: "1", time: "t", sender: "徐涛", text: "再问一次：44个类别？" }], pending: [], feedback: [loop("d", { status: "done", title: "整理44个事件类别", note: "- 2026-10-15: Finished: replied with the list" })], now: "n" });
	assert.match(p, /\(me\) that answers or delivers what a loop asks[\s\S]*close it/);
	assert.match(p, /same ask again[\s\S]*recently done\/resolved/);
	assert.match(p, /acted on: 整理44个事件类别 \(2026-10-15: Finished: replied with the list\)/, "the judge sees what was done, so it recognises the repeat");
});

test("lines of work: the judge reads the map, files loops under lines, and moves a line's state without a card", async () => {
	const { judgePrompt, parseVerdict } = await import("../plugins/foryou/proactive.ts");
	const { applyLineEdits, linesForPrompt } = await import("../plugins/foryou/proactive-lines.ts");
	const lines = [{ id: "train", name: "Jev training", state: "Round 1 done", updated: "x" }];
	const map = linesForPrompt(lines, [loop("a", { line: "train" })]);
	assert.match(map, /line=train "Jev training" kind=research: Round 1 done; open loops: a/);
	const p = judgePrompt({ lines: map, me: "b", memory: "", source: { kind: "feishu", id: "x", name: "G" }, context: [], fresh: [{ id: "1", time: "t", sender: "k", text: "hi" }], pending: [], now: "n" });
	assert.match(p, /lines of work \(the map: read this first\)\n- line=train/);
	const v = parseVerdict(JSON.stringify({ alerts: [{ title: "Run bench", why: "w", action: "a", line: "bench", for: "me", evidence: "e" }], update: [{ id: "a", line: "train" }], close: [], lines: [{ id: "train", state: "Backtest +3%" }, { id: "Bench", name: "Benchmark", state: "started" }, { id: "nameless", state: "x" }] }));
	assert.equal(v.alerts[0].line, "bench"); assert.equal(v.update[0].line, "train");
	const r = applyLineEdits(lines, v.lines, "now");
	assert.deepEqual(r.lines.map(l => [l.id, l.state]), [["train", "Backtest +3%"], ["bench", "started"]], "progress moves the line; a new line needs a name");
	assert.equal(applyLineEdits(r.lines, [{ id: "bench", retire: true }]).lines[1].hidden, true);
});


test("regression: WeChat reads even while the Mac is locked, and a failed read restarts the stuck wx daemon", async () => {
	const src = await import("../plugins/foryou/proactive-sources.ts");
	assert.equal(src.Paused, undefined, "no lock pause: with Full Disk Access a locked Mac reads fine");
	const calls = [];
	const sleep = async () => {};
	await assert.rejects(src.wechatRead(["msg", "x"], { sleep, exec: async (c, a) => { calls.push([c, ...a]); if (c === "wechat-cli") throw Object.assign(new Error("Command failed: wechat-cli msg x"), { stderr: "Traceback...\nKeyError: 'data'\n" }); return { stdout: "" }; } }), /Command failed: wechat-cli msg x: KeyError: 'data'/, "the real cause is kept");
	assert.deepEqual(calls.map(c => c.slice(0, 3).join(" ")), ["wechat-cli msg x", "wechat-cli msg x", "wechat-cli msg x", "wx daemon stop", "wechat-cli msg x"], "retry twice, then restart the daemon and try once more");
	let n = 0;
	assert.deepEqual(await src.wechatRead(["a"], { sleep, exec: async () => { if (n++ === 0) throw new Error("flake"); return { stdout: '{"ok":1}' }; } }), { ok: 1 }, "a one-off flake is retried away");
	assert.deepEqual(await src.wechatRead(["a"], { exec: async () => ({ stdout: '{"code":0}' }) }), { code: 0 });
});





test("silence watch: a source kind with no good read for 6+ h shows as a problem", async () => {
	const { silentSources, sourceKind } = await import("../plugins/foryou/proactive.ts");
	assert.deepEqual(["WeChat: 盟军四人帮", "Feishu", "Feishu meetings", "Gmail", "DingTalk: x", "model"].map(sourceKind), ["WeChat", "Feishu", "Feishu meetings", "Gmail", "DingTalk", ""]);
	const now = Date.parse("2026-10-22T12:00:00Z");
	const p = silentSources({ WeChat: "2026-10-22T11:50:00Z", Gmail: "2026-10-22T02:00:00Z" }, ["WeChat", "Gmail", "Feishu"], now);
	assert.deepEqual(p, [{ text: "Gmail: no good read for 10 h", since: "2026-10-22T02:00:00Z" }]);
});

test("regression: Gmail IMAP retries through the proxy, then direct; mail that names no one but is a reviewer/advisor/school duty always passes", async () => {
	const { gmailImapRetry } = await import("../plugins/foryou/proactive-sources.ts");
	const { mustPass } = await import("../plugins/foryou/forward.ts");
	const seen = [];
	assert.equal(await gmailImapRetry(async o => { seen.push(o.proxy ?? "direct"); if (seen.length < 3) throw new Error("Client network socket disconnected"); return "ok"; }, "http://p:1", async () => {}), "ok");
	assert.deepEqual(seen, ["http://p:1", "http://p:1", "direct"]);
	await assert.rejects(gmailImapRetry(async () => { throw new Error("imap timeout"); }, "http://p:1", async () => {}), /imap timeout/);
	const m = (sender, subject) => ({ id: "1", time: "", sender, text: `Subject: ${subject}\nbody` });
	assert.ok(mustPass(m("PacificVis 2027 Papers (Journal Track)", "[submission 3549] new discussion comment")));
	assert.ok(mustPass(m("advisor", "Fw: 转发: 【重要】2027年度省自然科学基金“新苗项目”附件-10.23前反馈")));
	assert.ok(mustPass(m("Microsoft CMT", "WISE26 : Invitation to chair sessions")));
	assert.ok(mustPass(m("叶青", "@10 没打勾的是还没交学年小结的 ddl为周三晚上八点前。")), "a class deadline ask passes");
	assert.ok(!mustPass(m("NLP Newsletter", "Top AI Papers of the Week")));
	assert.ok(!mustPass(m("X", "Your receipt from X")));
	assert.ok(mustPass(m("Someone", "hello"), ["^Someone$"]), "config passList adds patterns");
});

test("regression: DingTalk is started when closed (its local DB only updates while it runs), and the snapshot's newest time is kept", async () => {
	const src = await import("../plugins/foryou/proactive-sources.ts");
	const calls = [];
	assert.equal(await src.ensureDingTalk(async (c, a) => { calls.push([c, ...a].join(" ")); if (c === "pgrep") throw new Error("no"); return { stdout: "" }; }), true);
	assert.deepEqual(calls, ["pgrep -x DingTalk", "open -ga DingTalk"]);
	assert.equal(await src.ensureDingTalk(async () => ({ stdout: "123" })), false, "running: left alone");
	assert.equal(src.newestTime([{ messages: [{ time: "2026-10-19T02:00:00Z" }] }, { messages: [{ time: "2026-10-21T02:00:00Z" }, { time: "x" }] }]), "2026-10-21T02:00:00Z");
	const { all } = src.dingAdapters(() => [{ id: "c", name: "博2班", me: "m", messages: [{ id: "1", time: "2026-10-19T02:00:00Z", sender: "a", text: "x" }] }], async () => false);
	await all.expand({ kind: "dingtalk-all", id: "", name: "DingTalk" });
	assert.equal(src.dingNewest.at, "2026-10-19T02:00:00Z");
});


async function liveKeyboard(t, dir, draft = "", batchHub = async () => "nohub") {
 const pi = fakePi(), widgets = [], notes = [];
 const answers = [];
 register(pi, { dir, sessions: async () => [], cardPollMs: 60_000, answer: async (id, body) => (answers.push([id, body]), "ok"), batch: batchHub });
 const ctx = macCtx("pix-foryou", [], notes, widgets); ctx.mode = "tui";
 let input, removed = 0;
 ctx.ui.getEditorText = () => draft;
 ctx.ui.onTerminalInput = fn => { input = fn; return () => { removed++; input = undefined; }; };
 for (const start of pi.handlers.session_start) await start({}, ctx);
 await new Promise(resolve => setTimeout(resolve, 10));
 t.after(() => pi.handlers.session_shutdown.forEach(fn => fn({}, ctx)));
 return { pi, ctx, widgets, notes, answers, key: data => input?.(data), open: () => cardCmd(pi, ctx), installed: () => typeof input === "function", removed: () => removed };
}




test("Mac stale strip selection never replies to another row; shutdown releases the terminal hook", async t => {
 const { addLive, takeLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp();addLive(d,{source:"B",sourceKey:"wechat:b",why:"Still waiting"});const first=addLive(d,{source:"A",sourceKey:"wechat:a",why:"Already handled"});
 const f=await liveKeyboard(t,d);await f.open();takeLive(first.id,d);f.key("\r");
 assert.deepEqual(f.pi.sent,[]);
 f.pi.handlers.session_shutdown.forEach(fn=>fn({},f.ctx));assert.equal(f.removed(),1);
});



test("switching to RPC or another session removes terminal input ownership", async t => {
 const d=tmp(),f=await liveKeyboard(t,d);
 for(const start of f.pi.handlers.session_start) await start({}, {...f.ctx,mode:"rpc"});
 assert.equal(f.installed(),false);assert.equal(f.removed(),1);
 for(const start of f.pi.handlers.session_start) await start({}, {...f.ctx,sessionManager:{getSessionId:()=>"other"}});
 assert.equal(f.installed(),false);
});

test("Mac 4u list: recent rows inline (max 3) then '+N more'; ↓ then ←→ browse in place as n/N; ctrl+\\\\ folds to one line and survives a reload", async t => {
 const { addLive } = await import("../plugins/foryou/live-strip.ts");
 const { visibleWidth } = await import("@earendil-works/pi-tui");
 const d=tmp(loop("c"));for (const k of "abcdef") addLive(d,{source:`WeChat: ${k}`,sourceKey:`wechat:${k}`,why:`Ask ${k}`});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 const v=live();assert.equal(v.length,7,"every row listed (brook 11-08)");assert.match(v[0],/Ask f/,"newest first");assert.doesNotMatch(v.join("\n"),/older|more/);
 for (const l of v) assert.ok(visibleWidth(l)<=72);
 await f.open();for (let i=0;i<4;i++) f.key("\x1b[B");assert.match(live().find(l=>l.startsWith("›")),/Ask b/);f.key("\x1b");
 assert.deepEqual(f.key("\x1c"),{consume:true});assert.deepEqual(live(),["4u 7"]);
 const g=await liveKeyboard(t,d);assert.deepEqual(g.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1),["4u 7"],"fold remembered");
 g.key("\x1c");assert.equal(g.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1).length,7);
});




test("Mac list s shows the card's plain detail (title, source, prepared, notes), no option list; Esc back to the 2-line list", async t => {
 const d=tmp(loop("c"));
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 await f.open();const list=live();f.key("s");const v=live();
 assert.equal(v[0],"esc back");assert.match(v.join("\n"),/Loop c/);assert.doesNotMatch(v.join("\n"),/Do it here|Discuss|Later|Not important/);
 for (const l of v) assert.ok(l.length<=72);
 f.key("\x1b");assert.deepEqual(live(),list);assert.deepEqual(f.pi.sent,[]);assert.equal(f.notes.find(n=>n.title),undefined);
});



test("4u strip (brook 11-03): 4u's own cards show the text alone; other senders keep their name", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),r=(id,who)=>({id,kind:"card",who,gist:"G"+id,full:"F",source:"WeChat",at:now-3600e3,urgent:false});
 assert.deepEqual(forYouLines([r("a","4u"),r("b","Parker")],undefined,false,false,now),["Ga","Parker  Gb"]);
});



test("card prefill outcome: unchanged sends the pick, edited sends his words, no mark is a normal message", async () => {
 const { prefillOutcome, prefillText } = await import("../plugins/foryou/card-prefill.ts");
 const p={id:"a",text:prefillText("Reply","Noel:  asks for the CSV")};
 assert.equal(p.text,"↳ Reply: Noel: asks for the CSV");
 assert.deepEqual(prefillOutcome(p.text+"  ",p),{kind:"same"});
 assert.deepEqual(prefillOutcome("↳ send the old CSV",p),{kind:"edited",text:"send the old CSV"});
 assert.deepEqual(prefillOutcome("hello",p),{kind:"none"});
 assert.deepEqual(prefillOutcome("↳ ",p),{kind:"none"});
 assert.deepEqual(prefillOutcome(p.text,undefined),{kind:"none"});
});


test("Mac ↓ popup: d asks 'Drop N? y/n' for all marked rows; anything but y keeps them; y drops them, logged and reversible", async t => {
 const { addLive, readLive, restoreLive } = await import("../plugins/foryou/live-strip.ts");
 const { restoreItem } = await import("../plugins/foryou/proactive-store.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"Ask a"});const b=addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Ask b"});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 await f.open();f.key(" ");f.key("\x1b[B");f.key(" ");f.key("d");
 assert.equal(live().at(-1),"Drop 2? y/n");
 f.key("n");assert.equal(readLive(d).length,2,"no drop without y");assert.match(live().at(-1),/2 marked/,"marks kept");
 f.key("\x7f");assert.equal(live().at(-1),"Drop 2? y/n");f.key("y");
 assert.equal(live().filter(l=>/Ask/.test(l)).length,0,"gone on screen at once");assert.equal(live().at(-1),"removed, u undo");
 f.pi.handlers.session_shutdown.forEach(fn=>fn({},f.ctx));
 assert.deepEqual(readLive(d),[],"dropped");assert.ok(readFileSync(join(d,"live-dropped.jsonl"),"utf8").includes("Ask b"),"logged, not erased");
 assert.equal(restoreLive(b.id,d)?.why,"Ask b");assert.deepEqual(readLive(d).map(a=>a.why),["Ask b"],"reversible");
 assert.equal(restoreItem("c",d),false,"a card not dropped stays as it was");
});

test("Mac ↓ popup never exceeds Pi's 10-line widget cap (no '... (widget truncated)'); a long list scrolls with the ›", async () => {
 const { forYouLines, STRIP_RULE } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),rows=Array.from({length:20},(_,i)=>({id:"r"+i,kind:"card",who:"W"+i,gist:"G"+i,full:"F",source:"WeChat",at:now-i*3600e3*3,urgent:false}));
 for (const sel of ["r0","r10","r19"]) { const v=forYouLines(rows,sel,false,false,now); assert.ok([STRIP_RULE,...v].length<=10,String(v.length)); assert.ok(v.some(l=>l.startsWith("›")&&l.includes("G"+sel.slice(1))),sel); }
});

test("pass list (11-03): brook's own message is never forced (his WeChat name has 某大学); chat deadline words go to the model; the row shows who + what they said", async () => {
	const { mustPass, forcedRow } = await import("../plugins/foryou/forward.ts");
	const msg = (sender, text) => ({ id: "1", time: "", sender, text });
	assert.ok(!mustPass(msg("王小明 某大学 brook", "哇塞"), [], { me: "小 brook", mail: false }), "own name containing 某大学 is not forced");
	assert.ok(mustPass(msg("郭亮 某大学", "下周组会改到周三"), [], { me: "小 brook", mail: false }), "someone else from 某大学 still passes");
	assert.ok(!mustPass(msg("张伟50", "心理团辅报名截止今晚，@所有人 请接龙"), [], { me: "王小明", mail: false }), "a chat signup with 截止/@所有人 goes to the model");
	assert.ok(mustPass(msg("Microsoft CMT", "Subject: Camera-ready deadline\nbody"), [], { me: "王小明", mail: true }), "mail deadlines still pass");
	const row = forcedRow([msg("advisor", "Subject: Fw: 新苗项目附件-10.23前反馈\nbody")]);
	assert.deepEqual(row, { who: "advisor", gist: "Fw: 新苗项目附件-10.23前反馈 body" });
	assert.doesNotMatch(row.gist, /pass list/);
});




// brook 11-09: "items just be same. I enter, it comes into the input box, that is enough, so we can discuss and decide one by one."
// One item kind: ask, card, memory row, weekly review are all title + ×. Enter only puts the item's text into the input: no popup,
// no Save / Don't save, no Do flow; sending it is a normal message to 4u.
test("11-09 brook 'items just be same. I enter, it comes into the input box': Mac Enter on any row only fills the input", async t => {
 const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
 const { proposeMemory, listProposals } = await import("../plugins/foryou/memory-proposals.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"First ask"});
 proposeMemory(d,{by:"daemon",change:{type:"rule-remove",match:"x"}});
 const f=await liveKeyboard(t,d);const selects=[];f.ctx.ui.select=async(...a)=>(selects.push(a),undefined);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 const got=[];
 for(let i=0;i<3;i++){await f.open();for(let j=0;j<i;j++)f.key("\x1b[B");const row=live().find(l=>l.startsWith("›"));f.key("\r");await new Promise(r=>setTimeout(r,20));got.push([row,f.ctx.ui.editor]);}
 for(const [row,ed] of got){assert.doesNotMatch(ed,/↳|Do it:|Reply:|Do:/,`plain text for ${row}: ${ed}`);assert.ok(ed&&row.includes(ed.slice(0,12)),`${row} -> ${ed}`);}
 assert.ok(got.some(([,e])=>/memory change/.test(e)),"memory row too");
 assert.deepEqual(selects,[],"no popup");
 const r=await sendEditor(f.pi,f.ctx);assert.notEqual(r?.action,"handled","a normal message to 4u");
 assert.deepEqual(f.answers,[]);assert.equal(readLive(d).length,1);assert.equal(listProposals(d).length,1,"nothing decided");
});
