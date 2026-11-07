// For you redesign: memory cards, work context + "to" routing, job cards (nothing runs without brook's tap),
// the daily pile check, and the judgment log.
import assert from "node:assert/strict";
import test from "node:test";
import { forYouHub, forYouRelayAllowed } from "../plugins/foryou/hub.ts";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgePrompt, parseInbox, parsePile, parseVerdict, pilePrompt, publicItem } from "../plugins/foryou/proactive.ts";
import { applyCardEdits, cardName, listCards, memoryForPrompt, migrateMemory, readIndex, relevantCards } from "../plugins/foryou/proactive-memory.ts";
import { answerCard, cardChoices, currentCard, sendTargets, suggestItem } from "../plugins/foryou/proactive-store.ts";
import register, { CARD_ALL, CARD_ELSE, CARD_NO, choiceLabel } from "../plugins/foryou/index.ts";

const loop = (id, extra = {}) => ({ id, at: "2026-10-09T08:34:00Z", title: `Loop ${id}`, why: "W", action: "Switch loader", refs: [], source: "Noel", sourceKey: "feishu:a", howToRead: "", status: "pending", ...extra });
const tmp = (...items) => { const d = mkdtempSync(join(tmpdir(), "pix-fy-")); writeFileSync(join(d, "inbox.jsonl"), items.map(i => JSON.stringify(i)).join("\n") + (items.length ? "\n" : "")); return d; };

test("memory: old memory.md moves into person/project cards; index keeps the rest and lists cards", () => {
	const d = tmp();
	writeFileSync(join(d, "memory.md"), "# Proactive memory\n\n## About me\n- I am brook.\n\n## People\n- Noel: teammate on newsapp.\n- 彭博: most active member.\n\n## Projects\n- newsapp (~/workspace/mango/newsapp): a decision model.\n  Order: data, then backtest.\n\n## Learned\n- something learned\n");
	assert.equal(migrateMemory(d), true);
	assert.equal(migrateMemory(d), false, "only once");
	assert.deepEqual(listCards(d).map(c => c.name), ["people/Noel", "people/彭博", "projects/newsapp"]);
	assert.match(listCards(d)[2].text, /^# newsapp \(~\/workspace\/mango\/newsapp\)\n- a decision model.\n- Order: data, then backtest.\n$/);
	const index = readIndex(d);
	assert.match(index, /- I am brook\./);
	assert.match(index, /- something learned/);
	assert.doesNotMatch(index, /## People/, "people moved out to cards");
	assert.match(index, /## Cards[\s\S]*- people\/Noel: teammate on newsapp\./);
});

test("memory: the judge gets the index plus only the cards the messages touch", () => {
	const d = tmp();
	applyCardEdits(d, [{ card: "people/Noel", add: ["data sources"], remove: [] }, { card: "people/Parker", add: ["design lead"], remove: [] }]);
	const msgs = [{ id: "1", time: "", sender: "Noel", text: "doc is ready" }];
	assert.deepEqual(relevantCards(listCards(d), { msgs }).map(c => c.name), ["people/Noel"]);
	const m = memoryForPrompt(d, { msgs });
	assert.match(m, /### Card people\/Noel/);
	assert.doesNotMatch(m, /### Card people\/Parker/);
	assert.match(m, /people\/Parker: .*design lead/, "the index still lists every card");
});

test("memory: card edits are dated and sourced, dedupe, remove by text, and reject unsafe names", () => {
	const d = tmp();
	const now = new Date("2026-10-12T10:00:00Z");
	let ch = applyCardEdits(d, [{ card: "projects/newsapp", add: ["Live Arena demo is the goal", "Live Arena demo is the goal"], remove: [] }], { source: "新闻群", now });
	assert.deepEqual(ch[0].added, ["- 2026-10-12: Live Arena demo is the goal (from 新闻群)"]);
	ch = applyCardEdits(d, [{ card: "projects/newsapp", add: ["Live Arena demo is the goal"], remove: [] }]);
	assert.equal(ch.length, 0, "same fact again is not added");
	ch = applyCardEdits(d, [{ card: "projects/newsapp", add: [], remove: ["Live Arena demo is the goal"] }]);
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

test("regression: a loop Pi finished does not sit silently in 'Pi is on it'", async () => {
	const { staleOnit } = await import("../plugins/foryou/proactive.ts");
	const { finishedItem } = await import("../plugins/foryou/proactive-store.ts");
	const now = Date.parse("2026-10-12T20:00:00Z");
	const old = loop("o", { status: "onit", session: "s", at_status: "2026-10-10T00:00:00Z" });
	const fresh = loop("f", { status: "onit", session: "s", at_status: "2026-10-12T19:00:00Z" });
	assert.deepEqual(staleOnit([old, fresh, loop("p")], now).map(i => i.id), ["o"], "untouched for 6 h comes back");
	// A session that finishes says so: the loop closes quietly with the result in its brief (no new card).
	const d = tmp(old);
	assert.equal(finishedItem("o", "  ", d), false);
	assert.ok(finishedItem("o", "Form filled, screenshot confirmed", d));
	const [it] = parseInbox(readFileSync(join(d, "inbox.jsonl"), "utf8"));
	assert.equal(it.status, "done", "finished work never re-notifies brook");
	assert.match(it.note, /Finished: Form filled/);
	assert.equal(currentCard(d), undefined, "no card for it");
});

test("regression: the pile check sees each loop's latest progress, so it can close finished ones", () => {
	const p = pilePrompt({ me: "b", memory: "", open: [loop("a", { note: "- 2026-10-10: old\n- 2026-10-11: Submitted and verified" })], now: "n" });
	assert.match(p, /latest progress: - 2026-10-11: Submitted and verified/);
	assert.match(p, /says the work is finished[\s\S]*close it/);
});

test("regression: ✓ Done and Now work from the phone through the relay", async () => {
	const { relayAllowed } = await import("../plugins/remote/remote-relay-agent.ts");
	for (const verb of ["act", "dismiss", "later", "done", "now", "card"]) assert.ok(forYouRelayAllowed(`/api/foryou/abc123/${verb}`, "POST"), verb);
	assert.ok(!forYouRelayAllowed("/api/foryou/abc123/rm", "POST"));
	assert.ok(forYouRelayAllowed("/api/foryou/line/bench/hide", "POST"), "swipe a line away from the phone");
	assert.ok(!forYouRelayAllowed("/api/foryou/line/bench/hide", "GET"));
});

test("health: a source failing 3 checks in a row shows in For you; one success clears it", async () => {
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
const live = [{ id: "pix-foryou", name: "For you", cwd: "/h" }, { id: "s1", name: "backtest", cwd: "/w/nd" }, { id: "s2", name: "mango", cwd: "/w/other" }, { id: "s3", name: "pix", cwd: "/w/pix" }];

test("card: For you shows the oldest loop that needs brook, one at a time", () => {
	const d = tmp(loop("new", { at: "2026-10-10T00:00:00Z" }), loop("old", { at: "2026-10-09T00:00:00Z" }), loop("parked", { at: "2026-10-01T00:00:00Z", status: "later", wakeAt: "2099-01-01" }));
	const c = currentCard(d, live, Date.parse("2026-10-12T00:00:00Z"));
	assert.equal(c.id, "old"); assert.equal(c.left, 1, "one more waits behind it");
	assert.equal(currentCard(tmp(), live), undefined);
});

test("card buttons: the judge writes them; a closed session becomes a new one; no buttons falls back to Do it here", () => {
	const v = parseVerdict(JSON.stringify({ alerts: [{ title: "Fix wallet", for: "me", evidence: "x", choices: [{ label: "Fix in mango", run: "s2" }, { label: "Ask Oak", run: "here", prompt: "Ask Oak for steps" }, { label: "Bad", run: "../x" }, { label: "Not now", run: "later" }, { label: "Discuss", run: "discuss" }, { label: "Too many", run: "here" }] }] }));
	assert.deepEqual(v.alerts[0].choices, [{ label: "Fix in mango", run: "s2" }, { label: "Ask Oak", run: "here", prompt: "Ask Oak for steps" }, { label: "Discuss", run: "discuss" }], "valid ones only, no Later (brook 11-06), at most 3");
	assert.match(judgePrompt({ me: "b", memory: "", source: { kind: "feishu", id: "c", name: "G" }, context: [], fresh: [], pending: [], now: "n" }), /"choices" are the buttons on his card: the 1-3 moves/);
	const it = loop("a", { project: "/w", choices: [...v.alerts[0].choices, { label: "Not now", run: "later" }] });
	assert.deepEqual(cardChoices(it, live).map(c => [c.label, c.run, c.name]), [["Fix in mango", "s2", "mango"], ["Ask Oak", "here", undefined], ["Discuss", "discuss", undefined]], "an old stored Later button is not shown");
	assert.deepEqual(cardChoices(it, []).map(c => c.run), ["new", "here", "discuss"], "session gone: a new session in the project");
	assert.deepEqual(cardChoices(loop("b"), live).map(c => c.label), ["Do it here", "Discuss"]);
});

test("card answers: a here button runs in For you with its prompt; a session button hands off; first answer wins; all logged", () => {
	const ch = [{ label: "Fix in mango", run: "s2", prompt: "Fix the wallet picker" }, { label: "Ask Oak", run: "here", prompt: "Ask Oak for steps" }, { label: "Talk", run: "discuss" }];
	const d = tmp(loop("a", { choices: ch }), loop("b", { choices: ch }), loop("c", { choices: ch }), loop("e"));
	const a = answerCard("a", "choice", { choice: 1, by: "phone", dir: d, live });
	assert.match(a.here, /tapped "Ask Oak" on loop a[\s\S]*Ask Oak for steps/);
	assert.equal(answerCard("a", "later", { dir: d }), undefined, "second answer loses");
	assert.equal(inbox(d).find(i => i.id === "a").session, "pix-foryou");
	assert.match(answerCard("b", "choice", { choice: 2, dir: d, live }).here, /Change nothing and send nothing yet/);
	assert.equal(answerCard("c", "choice", { choice: 7, dir: d, live }), undefined, "no such button");
	assert.equal(answerCard("c", "choice", { choice: 0, dir: d, live }).into, "s2");
	assert.equal(inbox(d).find(i => i.id === "c").action, "Fix the wallet picker", "the session gets the button's task");
	assert.equal(answerCard("e", "else", { text: " ", dir: d }), undefined);
	assert.match(answerCard("e", "else", { text: "Just thank Noel", dir: d }).here, /own instruction[\s\S]*Just thank Noel/);
	const log = readFileSync(join(d, "judgments.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
	assert.deepEqual(log.map(l => [l.id, l.answer, l.label]), [["a", "choice", "Ask Oak"], ["b", "choice", "Talk"], ["c", "choice", "Fix in mango"], ["e", "else", undefined]]);
});

test("card: a No button closes the loop; an old stored Later button is gone and indexes follow what is shown", () => {
	const ch = [{ label: "Not now", run: "later" }, { label: "Skip", run: "no" }];
	const d = tmp(loop("a", { choices: ch }), loop("b", { choices: ch }));
	assert.equal(answerCard("a", "choice", { choice: 1, dir: d }), undefined, "only one button shown");
	assert.ok(answerCard("b", "choice", { choice: 0, dir: d }));
	assert.equal(inbox(d).find(i => i.id === "b").status, "dismissed");
});

test("Mac: the card shows only in the For you session, with the judge's buttons, and answers through the hub", async () => {
	const d = tmp(loop("a", { choices: [{ label: "Fix in backtest", run: "s1" }, { label: "Discuss", run: "discuss" }] }));
	const pi = fakePi(), answers = [];
	register(pi, { dir: d, sessions: async () => live, answer: async (id, body) => (answers.push([id, body]), "ok"), cardPollMs: 60_000 });
	const shown = [], widgets = [];
	await pi.handlers.agent_end[0]({}, macCtx("s1", ["x"], shown, widgets));
	await new Promise(r => setTimeout(r, 20));
	assert.equal(shown.length + widgets.length, 0, "work sessions are never interrupted");
	const fix = choiceLabel({ label: "Fix in backtest", run: "s1", name: "backtest" });
	const fy = macCtx("pix-foryou", [fix], shown, widgets);
	pi.handlers.agent_end[0]({}, fy);
	await new Promise(r => setTimeout(r, 20));
	assert.equal(shown.length, 0, "the card never pops up by itself: For you keeps working");
	const list = widgets.filter(w => w[0] === "foryou-live").at(-1)[1].slice(1);
	assert.equal(list.length, 1, "no header, one quiet line"); assert.doesNotMatch(list[0], /^For you/);
	assert.match(list[0], /Loop a/, "the card's own row, whatever its age (brook 11-08)");
	await cardCmd(pi, fy);
	assert.deepEqual(shown[0].options, ["Fix in backtest (backtest) ›", "Discuss", CARD_ELSE, CARD_NO, CARD_ALL]);
	assert.deepEqual(answers, [], "a pick fills the input, nothing sent");
	assert.match(fy.ui.editor, /^↳ Fix in backtest: /);
	await sendEditor(pi, fy);
	assert.deepEqual(answers, [["a", { answer: "choice", choice: 0, text: undefined }]]);
});

test("Mac: without the hub the card answers directly; dismissing the picker changes nothing", async () => {
	const d = tmp(loop("a"));
	const pi = fakePi();
	register(pi, { dir: d, sessions: async () => [], answer: async () => "nohub", cardPollMs: 60_000 });
	await cardCmd(pi, macCtx("pix-foryou", [undefined]));
	assert.equal(pi.sent.length, 0); assert.equal(inbox(d)[0].status, "pending");
	await cardCmd(pi, macCtx("pix-foryou", [CARD_ELSE, "only draft it"]));
	assert.match(pi.sent[0], /only draft it/);
});

test("chat: the For you session knows which card brook is looking at, so he can talk about 'this one'", async () => {
	const { coordinatorContext } = await import("../plugins/foryou/proactive-store.ts");
	const d = tmp(loop("a", { choices: [{ label: "Fix it", run: "s1" }] }));
	const ctx = coordinatorContext(d, live);
	assert.match(ctx, /The card on brook's screen now\nid=a "Loop a" \(0 more after it\)/);
	assert.match(ctx, /"Fix it" -> s1/);
	assert.match(ctx, /chat with you about a card/);
});

test("every card can be dropped as not important, or sent to any open session (likeliest first, or a new one)", async () => {
	const it = loop("a", { project: "/w/mango", suggest: { session: "s1", at: "" } });
	const ses = [{ id: "s9", name: "other", cwd: "/x" }, { id: "s2", name: "mango", cwd: "/w/mango" }, ...live.filter(s => s.id === "s1"), { id: "pix-foryou", name: "For you", cwd: "/f" }];
	assert.deepEqual(sendTargets(it, ses, "/h").map(s => s.id), ["s1", "s2", "s9", "new"], "judge's pick, then same project, then the rest; never For you");
	const d = tmp(loop("a", { project: "/w" }), loop("b"), loop("c"));
	assert.equal(answerCard("a", "send", { to: "s9", dir: d }).into, "s9");
	assert.equal(answerCard("b", "send", { to: "new", dir: d }), undefined, "no project: no new session");
	assert.equal(answerCard("b", "send", { to: "../x", dir: d }), undefined);
	assert.ok(answerCard("c", "no", { dir: d }));
	assert.equal(inbox(d).find(i => i.id === "c").status, "dismissed");
	const log = readFileSync(join(d, "judgments.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
	assert.deepEqual(log.map(l => [l.id, l.answer, l.to]), [["a", "send", "s9"], ["c", "no", undefined]]);
});

test("Mac: one flat list. Open sessions are options in it (no second picker); the task shows once at the top", async () => {
	const d = tmp(loop("a", { project: "/w/nd" }));
	const pi = fakePi(), answers = [], shown = [];
	register(pi, { dir: d, sessions: async () => live, answer: async (id, body) => (answers.push([id, body]), "ok"), cardPollMs: 60_000 });
	const ctx = macCtx("pix-foryou", ["Do it in backtest ›"], shown);
	await cardCmd(pi, ctx); assert.match(ctx.ui.editor, /^↳ Do it in backtest: /); await sendEditor(pi, ctx);
	assert.equal(shown.length, 1, "a single picker");
	assert.match(shown[0].title, /Plan: Switch loader/);
	assert.deepEqual(shown[0].options, ["Do it here", "Discuss", "Do it in backtest ›", CARD_ELSE, CARD_NO, CARD_ALL], "only the session that fits the loop, not every open one");
	assert.deepEqual(answers, [["a", { answer: "send", choice: undefined, to: "s1", text: undefined }]]);
});

test("pile check writes specific buttons for old loops that have none, and the prompt shows what each loop is about", async () => {
	const { pilePrompt, parsePile } = await import("../plugins/foryou/proactive.ts");
	const p = pilePrompt({ me: "b", memory: "", now: "n", open: [loop("a", { why: "fake coins", action: "ask 王", choices: [{ label: "X", run: "here" }] }), loop("b")] });
	assert.match(p, /why: fake coins\n  next: ask 王\n  choices: X \(here\)/);
	assert.match(p, /never a generic set/);
	const v = parsePile(JSON.stringify({ choices: [{ id: "b", choices: [{ label: "Ask 王", run: "here" }, { label: "bad", run: "../" }] }, { id: "zz", choices: [{ label: "x", run: "here" }] }] }), new Set(["a", "b"]));
	assert.deepEqual(v.choices, [{ id: "b", choices: [{ label: "Ask 王", run: "here" }] }]);
});

test("loops tool choices: the coordinator publishes semantic buttons without blocking; they persist and come back as a card", async () => {
	const tools = new Map();
	const pi = { ...fakePi(), registerTool: t => tools.set(t.name, t) };
	const d = tmp(loop("a", { status: "onit", session: "s1" }));
	register(pi, { dir: d, sessions: async () => live, cardPollMs: 60_000 });
	const run = p => tools.get("loops").execute("t", p).then(r => r.content[0].text);
	assert.match(await run({ action: "choices", id: "a", question: "Merge these two?", choices: [{ label: "Merge them", run: "here" }, { label: "Keep both", run: "s1" }] }), /End your turn/);
	const it = inbox(d).find(i => i.id === "a");
	assert.equal(it.status, "pending"); assert.equal(it.action, "Merge these two?");
	const c = currentCard(d, live);
	assert.deepEqual(c.choices.map(x => [x.label, x.run]), [["Merge them", "here"], ["Keep both", "s1"]]);
	assert.match(await run({ action: "choices", id: "a", choices: [{ label: "bad", run: "../x" }] }), /no valid choices/);
	assert.match(await run({ action: "choices", id: "zz", choices: [{ label: "x", run: "here" }] }), /No open loop/);
});

test("a comment always goes to the For you chat, never opens or resumes the owner's tab; decisions send a quiet note", () => {
	const d = tmp(loop("a", { status: "pending", session: "s1" }), loop("b"), loop("c"), loop("e"));
	const r = answerCard("a", "else", { text: "use the other chart", dir: d, live });
	assert.equal(r.into, undefined, "no tab is opened for a comment");
	assert.match(r.here, /s1 owns[\s\S]*use the other chart[\s\S]*forward it to that session over chat/);
	assert.match(inbox(d).find(i => i.id === "a").note, /brook said: use the other chart/, "his comment shows on the post");
	assert.match(answerCard("b", "else", { text: "draft only", dir: d }).here, /own instruction[\s\S]*draft only/, "no owner: For you does it");
	assert.match(answerCard("c", "later", { dir: d }).note, /removed it/, "no Later state: an old later closes it (brook 11-08)");
	assert.equal(inbox(d).find(i => i.id === "c").status, "dismissed");
	assert.match(answerCard("e", "no", { dir: d }).note, /removed it/);
});

test("coordinator prompt: prefer relevant sessions, publish choices instead of blocking, no unapproved risky work", async () => {
	const { coordinatorContext } = await import("../plugins/foryou/proactive-store.ts");
	const ctx = coordinatorContext(tmp(), live);
	assert.match(ctx, /Never push work into an unrelated session/);
	assert.match(ctx, /do not ask with a blocking question\. Use the loops tool action "choices"/);
	assert.match(ctx, /type his\nown answer instead/);
	assert.match(ctx, /Do not start expensive or risky work/);
});

test("regression: typing no/done on a card acts on the loop; 'later' is no longer a button, so it goes to For you as text", () => {
	const d = tmp(loop("a"), loop("b"), loop("c"), loop("e"));
	assert.match(answerCard("a", "else", { text: "later", dir: d, now: new Date("2026-10-13T05:00:00") }).here, /own instruction/);
	assert.notEqual(inbox(d).find(i => i.id === "a").status, "later");
	assert.equal(answerCard("b", "else", { text: "算了", dir: d }).here, undefined);
	assert.equal(inbox(d).find(i => i.id === "b").status, "dismissed");
	answerCard("c", "else", { text: "Done.", dir: d });
	assert.equal(inbox(d).find(i => i.id === "c").status, "done");
	assert.match(answerCard("e", "else", { text: "later reply to Noel with the doc", dir: d }).here, /own instruction/, "a real instruction still goes to For you");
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

test("Mac: in For you, a short reply (a button number, no/done) answers the waiting card; other text is chat", async () => {
	const d = tmp(loop("a", { choices: [{ label: "Fix it", run: "s1" }, { label: "Talk", run: "discuss" }] }));
	const pi = fakePi(), answers = [], notes = [];
	register(pi, { dir: d, sessions: async () => live, answer: async (id, body) => (answers.push([id, body]), "ok"), cardPollMs: 60_000 });
	const ctx = macCtx("pix-foryou", [], notes);
	const send = text => pi.handlers.input[0]({ type: "input", text, source: "interactive" }, ctx);
	assert.equal((await send("why this one?")).action, "continue");
	assert.equal((await send("2")).action, "handled");
	assert.equal((await send("latter")).action, "continue", "later is chat now (brook 11-06)");
	assert.equal((await send("done")).action, "handled");
	assert.equal((await send("9")).action, "continue", "no such button: plain chat");
	assert.deepEqual(answers, [["a", { answer: "choice", choice: 1 }], ["a", { answer: "else", text: "done" }]]);
	assert.equal((await pi.handlers.input[0]({ type: "input", text: "2", source: "interactive" }, macCtx("s1", []))).action, "continue", "other sessions untouched");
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

test("Otty sidebar: the For you tab shows the hand icon while a card waits, and clears when none", async () => {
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

test("transparent decision: every card button says what it would do, in plain words", () => {
	const d = tmp(loop("a", { choices: [{ label: "Fix in backtest", run: "s1", prompt: "Patch the loader and rerun" }, { label: "Talk", run: "discuss" }, { label: "Not now", run: "later" }, { label: "Skip", run: "no" }] }));
	const c = currentCard(d, live);
	assert.deepEqual(c.choices.map(x => x.task), ["Patch the loader and rerun", "For you talks it through with you first; changes nothing", "Close the loop; nothing is done"]);
	assert.equal(c.task, "Switch loader");
});

test("Mac: with several cards waiting, ← / → flip between them in the picker", async () => {
	const d = tmp(loop("a"), { ...loop("b"), at: "2026-10-09T09:00:00Z" });
	const pi = fakePi(), shown = [];
	register(pi, { dir: d, sessions: async () => [], answer: async () => "ok", cardPollMs: 60_000 });
	let keys;
	const ctx = macCtx("pix-foryou", [], shown);
	const keyQueue = ["\x1b[C", "\x1b[C", "\x1b[D", null];
	ctx.ui.onTerminalInput = h => { keys = h; return () => { keys = undefined; }; };
	ctx.ui.select = async (title, options, o) => {
		shown.push({ title, options });
		const k = keyQueue.shift();
		if (!k) return undefined;
		assert.deepEqual(keys(k), { consume: true });
		assert.equal(o.signal.aborted, true);
		return undefined;
	};
	await cardCmd(pi, ctx);
	assert.deepEqual(shown.map(x => x.title.split("\n")[0]), ["Loop a", "Loop b", "Loop a", "Loop b"], "→ wraps around, ← goes back");
	assert.match(shown[0].title, /1 of 2 {3}← → more cards/);
	assert.equal(keys, undefined, "key listener removed when the picker closes");
});

for (const n of [2, 3]) test(`Mac regression: one ← / → press flips one card, even when the terminal also sends the key release (${n} cards)`, async () => {
	const cards = ["a", "b", "c"].slice(0, n).map((id, k) => ({ ...loop(id), at: `2026-10-09T0${9 - k}:00:00Z` }));
	const d = tmp(...cards);
	const pi = fakePi(), shown = [];
	register(pi, { dir: d, sessions: async () => [], answer: async () => "ok", cardPollMs: 60_000, badge: () => {} });
	const ctx = macCtx("pix-foryou", [], shown);
	let keys;
	ctx.ui.onTerminalInput = h => { keys = h; return () => { if (keys === h) keys = undefined; }; };
	// Each press sends press + release (kitty): the release reaches whatever picker is open next.
	const presses = [["\x1b[1;1:1C", "\x1b[1;1:3C"], ["\x1b[1;1:1C", "\x1b[1;1:3C"], ["\x1b[1;1:1D", "\x1b[1;1:3D"]];
	let pendingRelease;
	ctx.ui.select = async (title) => {
		shown.push(title.split("\n")[0]);
		if (pendingRelease) { assert.deepEqual(keys(pendingRelease), { consume: true }); pendingRelease = undefined; }
		const p = presses.shift();
		if (!p) return undefined;
		keys(p[0]); keys(p[0]); // a stray duplicate in the same picker is ignored too
		pendingRelease = p[1];
		return undefined;
	};
	await cardCmd(pi, ctx);
	const want = n === 2 ? ["Loop b", "Loop a", "Loop b", "Loop a"] : ["Loop c", "Loop b", "Loop a", "Loop b"]; // oldest first
	assert.deepEqual(shown, want);
});

test("Mac regression: the 4s card refresh does not close a picker showing card 2; it closes only when that card is answered elsewhere; every step is logged", async () => {
	const d = tmp(loop("a"), { ...loop("b"), at: "2026-10-09T09:00:00Z" });
	const pi = fakePi(), shown = [];
	register(pi, { dir: d, sessions: async () => [], answer: async () => "ok", cardPollMs: 60_000, badge: () => {} });
	const ctx = macCtx("pix-foryou", [], shown);
	let keys, aborted = [];
	ctx.ui.onTerminalInput = h => { keys = h; return () => {}; };
	let release;
	ctx.ui.select = (title, options, o) => new Promise(res => {
		shown.push(title.split("\n")[0]);
		o.signal.addEventListener("abort", () => { aborted.push(title.split("\n")[0]); res(undefined); });
		if (shown.length === 1) keys("\x1b[C"); else release = res;
	});
	const run = cardCmd(pi, ctx);
	await new Promise(r => setTimeout(r, 20));
	assert.deepEqual(shown, ["Loop a", "Loop b"]);
	await pi.handlers.agent_end[0]({}, ctx); await new Promise(r => setTimeout(r, 20)); // the periodic refresh
	assert.deepEqual(aborted, ["Loop a"], "card 2 stays open through a refresh");
	writeFileSync(join(d, "inbox.jsonl"), JSON.stringify(loop("a")) + "\n"); // b answered on the phone
	await pi.handlers.agent_end[0]({}, ctx); await new Promise(r => setTimeout(r, 20));
	assert.deepEqual(aborted, ["Loop a", "Loop b"], "closes once its card is gone");
	await run;
	const log = readFileSync(join(d, "card-ui.log"), "utf8").trim().split("\n").map(l => JSON.parse(l).event);
	for (const e of ["picker open", "key →", "picker closed: card answered or gone"]) assert.ok(log.includes(e), `${e} logged: ${log}`);
});

test("nested pick: an action can run here, in a new session, or in any session brook picks, not only the judge's", () => {
	const d = tmp(loop("a", { project: "/w/nd", choices: [{ label: "Fix", run: "s1", prompt: "Patch it" }, { label: "Talk", run: "discuss" }] }));
	const r = answerCard("a", "choice", { choice: 0, to: "here", dir: d, live });
	assert.ok(r.here && !r.into, "runs in For you");
	assert.match(r.here, /Patch it/);
	const d2 = tmp(loop("a", { project: "/w/nd", choices: [{ label: "Fix", run: "s1", prompt: "Patch it" }] }));
	assert.equal(answerCard("a", "choice", { choice: 0, to: "new", dir: d2, live }).into, "new");
	const d3 = tmp(loop("a", { choices: [{ label: "Talk", run: "discuss" }] }));
	assert.ok(answerCard("a", "choice", { choice: 0, to: "s2", dir: d3, live }).here, "discuss ignores a where");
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

test("proactive: a new loop is prepared under the hood (read-only) and the result shows on its card", async () => {
	const { preparePrompt } = await import("../plugins/foryou/proactive.ts");
	const { preparedItem } = await import("../plugins/foryou/proactive-store.ts");
	const p = preparePrompt(loop("n", { title: "Send 44 categories", howToRead: "lark-cli x" }));
	assert.match(p, /read-only[\s\S]*Do not send, submit/);
	assert.match(p, /action "prepared", id n/);
	const d = tmp(loop("n"));
	assert.equal(preparedItem("n", "  ", d), false);
	assert.ok(preparedItem("n", "Draft: 44 categories, top 10 below…", d));
	assert.equal(currentCard(d).prepared, "Draft: 44 categories, top 10 below…");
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

test("For you knows the whole picture: open jobs with due/back dates and prep, and it recommends what's next", async () => {
	const { coordinatorContext } = await import("../plugins/foryou/proactive-store.ts");
	const d = tmp(loop("a", { title: "Submit interview times", due: "2026-10-16", prepared: "Form link: x" }), loop("b", { title: "Benchmark run", status: "later", wakeAt: "2099-01-02T00:00:00Z" }));
	const c = coordinatorContext(d, []);
	assert.match(c, /id=a \[needs brook, due 2026-10-16\] Submit interview times[\s\S]*prepared: Form link: x/);
	assert.match(c, /id=b \[later, back 2099-01-02\] Benchmark run/);
	assert.match(c, /"what's next"[\s\S]*Recommend the ONE thing to do now and why/);
	assert.match(c, /Next: <the next job> — do it\?/);
});

test("Mac: ⌘⇧Y with no card waiting lists everything unfinished; picking one talks it through in For you", async () => {
	const d = tmp(loop("p", { status: "onit", session: "s1" }), loop("q", { status: "later", wakeAt: "2099-01-01T09:00:00Z" }));
	const pi = fakePi(), shown = [];
	register(pi, { dir: d, sessions: async () => live, cardPollMs: 60_000 });
	await cardCmd(pi, macCtx("pix-foryou", [opts => opts[1]], shown));
	assert.equal(shown[0].title, "Unfinished, 2");
	assert.match(shown[0].options[0], /^on it +Loop p$/);
	assert.match(shown[0].options[1], /^waiting +Loop q, back /);
	assert.match(pi.sent[0], /^Let's look at loop q: Loop q, back .*\. Where does it stand\?$/);
	// Nothing open: a short note, no list.
	const pi2 = fakePi(), notes = [];
	register(pi2, { dir: tmp(), sessions: async () => live, cardPollMs: 60_000 });
	await cardCmd(pi2, macCtx("pix-foryou", [], notes));
	assert.deepEqual(notes, ["Nothing unfinished."]);
});

test("session names on cards: three sessions in one folder show their unique board names plus a short 'doing' hint; a card that names a session gets no generic 'Do it in' rows", async () => {
	const { sessionLabeler } = await import("../plugins/core/session-label.ts");
	const { sendLabel } = await import("../plugins/foryou/index.ts");
	const board = [["m1", "mango"], ["m2", "mango-2"], ["m3", "mango-3"]].map(([session, name]) => ({ name, session, cwd: "/w/mango", pid: 1, at: 0 }));
	const label = sessionLabeler(board, { m2: { line: "Three y2 GPU jobs are running; Kestrel waits on Enhao" } });
	const ses = ["m1", "m2", "m3"].map(id => ({ id, name: "mango", cwd: "/w/mango" }));
	const it = { ...loop("a"), project: "/w/mango" };
	const t = sendTargets(it, ses, "/h", label);
	assert.deepEqual(t.filter(s => s.id !== "new").map(sendLabel), ["Do it in mango ›", "Do it in mango-2, Three y2 GPU jobs are running… ›", "Do it in mango-3 ›"]);
	assert.equal(new Set(t.map(sendLabel)).size, t.length, "no two rows read the same");
	assert.equal(cardChoices({ ...it, choices: [{ label: "Fix", run: "m3" }] }, ses, label)[0].name, "mango-3");
	// Mac picker: the card's own choice already names a session, so no generic rows are added.
	const d = tmp({ ...loop("a"), project: "/w/mango", choices: [{ label: "Fix", run: "m3", prompt: "Fix it" }, { label: "Talk", run: "discuss" }] });
	const pi = fakePi(), shown = [];
	register(pi, { dir: d, sessions: async () => ses, answer: async () => "ok", cardPollMs: 60_000, badge: () => {} });
	await cardCmd(pi, macCtx("pix-foryou", [], shown));
	assert.equal(shown[0].options.filter(o => /^Do it in/.test(o)).length, 0, shown[0].options.join(" | "));
});

test("a line with nothing concrete is not a post: forYouView gives each line its open loops", async () => {
	const { mkdtempSync, writeFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { forYouView } = await import("../plugins/foryou/proactive-store.ts");
	const dir = mkdtempSync(join(tmpdir(), "fy-lines-"));
	writeFileSync(join(dir, "lines.json"), JSON.stringify([{ id: "phd", name: "PhD / school", state: "Ongoing", updated: "x" }, { id: "b", name: "Bench", project: "~/w/nd", state: "s", updated: "x" }]));
	writeFileSync(join(dir, "inbox.jsonl"), JSON.stringify({ id: "q1", at: new Date().toISOString(), title: "Check the result", why: "w", line: "phd", source: "DingTalk", status: "pending" }) + "\n");
	const v = forYouView(dir);
	const phd = v.lines.find(l => l.id === "phd"), b = v.lines.find(l => l.id === "b");
	assert.deepEqual(phd.loops.map(l => [l.title, l.you]), [["Check the result", true]], "the line knows what it waits on");
	assert.equal(b.project, "~/w/nd", "project kept so the phone can jump to its session");
	assert.deepEqual(b.loops, []);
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

test("Mac: live asks show as a quiet widget in the For you session; /live <n> reply|later acts like the phone", async () => {
	const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
	const d = tmp();
	addLive(d, { source: "WeChat: Noel", sourceKey: "wechat:k", why: "Noel asks for the CSV" });
	addLive(d, { source: "Feishu: G", sourceKey: "feishu:g", why: "@brook review" });
	const pi = fakePi(), widgets = [], notes = [];
	register(pi, { dir: d, sessions: async () => [], cardPollMs: 60_000 });
	const fy = macCtx("pix-foryou", [], notes, widgets);
	pi.handlers.agent_end[0]({}, fy);
	await new Promise(r => setTimeout(r, 20));
	const w = widgets.find(x => x[0] === "foryou-live"); assert.match(w[1][0], /^\x1b\[2m─+\x1b\[22m$/, "thin dim rule above the rows, apart from the todo list"); w[1] = w[1].slice(1);
	assert.deepEqual(w[1], ["G  @brook review", "Noel  Noel asks for the CSV"], "no header; recent asks inline, newest first");
	await pi.commands["/live"].handler("2 reply", fy);
	assert.match(pi.sent.at(-1), /Reply now\].*Noel asks for the CSV/);
	await pi.commands["/live"].handler("1 later", fy);
	assert.equal(pi.sent.length, 1, "later does not wake For you");
	assert.deepEqual(readLive(d), []);
	assert.equal(widgets.at(-1)[0], "foryou-live"); assert.equal(widgets.at(-1)[1], undefined, "strip gone");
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
 return { pi, ctx, widgets, notes, answers, key: data => input?.(data), installed: () => typeof input === "function", removed: () => removed };
}

test("Mac ↓ on an empty input focuses the list without a dialog; Enter puts the ask into his input (nothing sent); Enter there sends the [do] prompt and drops the row", async t => {
 const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
 const d = tmp();addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"First ask"});addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Second ask"});
 const f=await liveKeyboard(t,d);
 assert.equal(f.installed(),true);
 assert.deepEqual(f.key("\x1b[B"),{consume:true});f.key("\x1b[B");f.key("\r");
 assert.equal(f.ctx.ui.editor,"↳ Reply: First ask","in the input, editable");assert.deepEqual(f.pi.sent,[],"nothing sent yet");assert.equal(readLive(d).length,2);
 assert.equal((await sendEditor(f.pi,f.ctx))?.action,"handled");
 assert.match(f.pi.sent[0],/^\[do\] live ask wechat:a: First ask/, "newest first, ↓ moves to the older one");
 assert.equal(readLive(d).length,1);assert.equal(f.notes.length,0,"no modal or redesign");
 assert.equal(f.key("s"),undefined,"typing resumes outside focus");
});

test("Mac ↓ opens a popup with every open card grouped (Overdue, Today, Older); arrows move the ›; Esc closes; every line fits 72, no '·'", async t => {
 const { addLive } = await import("../plugins/foryou/live-strip.ts");
 const { visibleWidth } = await import("@earendil-works/pi-tui");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"First ask"});addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Do the thing",verb:"do"});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 const before=live();f.key("\x1b[B");const open=live();
 assert.deepEqual(open.filter(l=>/^(Overdue|Today|Older)$/.test(l)),["Today","Older"],"grouped");
 assert.equal(open.filter(l=>/^[› ][✓ ] \S/.test(l)).length,3,"all cards at once");
 assert.match(open.find(l=>l.startsWith("›")),/Do the thing/);assert.equal(open.at(-1),"enter do  space mark  s show  d drop  u undo  esc");
 f.key("\x1b[B");assert.match(live().find(l=>l.startsWith("›")),/First ask/);
 f.key("\x1b[B");assert.match(live().find(l=>l.startsWith("›")),/Loop c/,"↓ crosses into Older");
 f.key("\x1b[A");assert.match(live().find(l=>l.startsWith("›")),/First ask/,"↑ steps back");
 for (const l of live()) { assert.ok(visibleWidth(l)<=72,l); assert.doesNotMatch(l,/·/); }
 f.key("\x1b");assert.deepEqual(live(),before,"Esc closes back to the strip");
});

test("Mac list with a draft: ↓ stays with the editor; the shortcut focuses and Enter does it, the draft kept", async t => {
 const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp();addLive(d,{source:"A",sourceKey:"wechat:a",why:"Do this"});
 const f=await liveKeyboard(t,d,"unfinished draft");
 assert.equal(f.key("\x1b[B"),undefined,"normal draft completion remains available");
 await cardCmd(f.pi,f.ctx);f.key("\r");assert.equal(f.ctx.ui.editor,"↳ Reply: Do this");
 await sendEditor(f.pi,f.ctx);assert.match(f.pi.sent[0],/^\[do\].*Do this/);assert.deepEqual(readLive(d),[]);
 f.ctx.ui.getEditorText=()=>f.ctx.ui.editor;await new Promise(r=>setTimeout(r,5));assert.equal(f.ctx.ui.editor,"unfinished draft","the draft comes back");
});

test("Mac stale strip selection never replies to another row; shutdown releases the terminal hook", async t => {
 const { addLive, takeLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp();addLive(d,{source:"B",sourceKey:"wechat:b",why:"Still waiting"});const first=addLive(d,{source:"A",sourceKey:"wechat:a",why:"Already handled"});
 const f=await liveKeyboard(t,d);f.key("\x1b[B");takeLive(first.id,d);f.key("\r");
 assert.deepEqual(f.pi.sent,[]);
 f.pi.handlers.session_shutdown.forEach(fn=>fn({},f.ctx));assert.equal(f.removed(),1);
});

test("Mac cards and live asks are one list: Enter on a card row does it through the hub, never the picker", async t => {
 const {addLive}=await import("../plugins/foryou/live-strip.ts");
 const d=tmp(loop("a"));addLive(d,{source:"A",sourceKey:"wechat:a",why:"Waiting too"});
 const f=await liveKeyboard(t,d);
 assert.equal(f.widgets.find(([key])=>key==="foryou-card")?.[1],undefined,"no second card widget");
 const list=f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);assert.equal(list.length,2,"every card is its own row (brook 11-08)");assert.doesNotMatch(list.join("\n"),/older/);
 f.key("\x1b[B");f.key("\x1b[C");f.key("\r");assert.equal(f.ctx.ui.editor,"↳ Do it: Loop a");assert.deepEqual(f.answers,[]);
 await sendEditor(f.pi,f.ctx);await new Promise(r=>setTimeout(r,10));
 assert.equal(f.notes.find(n=>n.title),undefined,"no picker page");assert.deepEqual(f.answers,[["a",{answer:"do"}]]);
 assert.equal(f.key("\x1b[121;10u"),undefined,"⌘⇧Y still reaches Pi's dispatcher");
 assert.deepEqual(f.pi.sent,[]);
});

test("Mac live reply while busy queues a follow-up, never steering or sending externally", async t => {
 const {addLive}=await import("../plugins/foryou/live-strip.ts");const d=tmp();addLive(d,{source:"A",sourceKey:"wechat:a",why:"Waiting"});
 const f=await liveKeyboard(t,d);f.ctx.isIdle=()=>false;f.key("\x1b[B");f.key("\r");await sendEditor(f.pi,f.ctx);
 assert.deepEqual(f.pi.deliveries,[{deliverAs:"followUp"}]);
});

test("switching to RPC or another session removes terminal input ownership", async t => {
 const d=tmp(),f=await liveKeyboard(t,d);
 for(const start of f.pi.handlers.session_start) await start({}, {...f.ctx,mode:"rpc"});
 assert.equal(f.installed(),false);assert.equal(f.removed(),1);
 for(const start of f.pi.handlers.session_start) await start({}, {...f.ctx,sessionManager:{getSessionId:()=>"other"}});
 assert.equal(f.installed(),false);
});

test("Mac For you list: recent rows inline (max 3) then '+N more'; ↓ then ←→ browse in place as n/N; ctrl+\\\\ folds to one line and survives a reload", async t => {
 const { addLive } = await import("../plugins/foryou/live-strip.ts");
 const { visibleWidth } = await import("@earendil-works/pi-tui");
 const d=tmp(loop("c"));for (const k of "abcdef") addLive(d,{source:`WeChat: ${k}`,sourceKey:`wechat:${k}`,why:`Ask ${k}`});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 const v=live();assert.equal(v.length,7,"every row listed (brook 11-08)");assert.match(v[0],/Ask f/,"newest first");assert.doesNotMatch(v.join("\n"),/older|more/);
 for (const l of v) assert.ok(visibleWidth(l)<=72);
 f.key("\x1b[B");for (let i=0;i<4;i++) f.key("\x1b[B");assert.match(live().find(l=>l.startsWith("›")),/Ask b/);f.key("\x1b");
 assert.deepEqual(f.key("\x1c"),{consume:true});assert.deepEqual(live(),["For you 7"]);
 const g=await liveKeyboard(t,d);assert.deepEqual(g.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1),["For you 7"],"fold remembered");
 g.key("\x1c");assert.equal(g.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1).length,7);
});

test("For you list sorts by time only: a due card does not jump ahead of a newer ask", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),r=(id,h,due)=>({id,kind:"card",who:id,gist:"g"+id,full:"g",source:"WeChat",at:now-h*3600e3,urgent:false,...(due?{due}:{})});
 const v=forYouLines([r("new",1),r("due",2,"tomorrow")],undefined,false,false,now);
 assert.deepEqual(v,["new  gnew","due  gdue, due tomorrow"]);
});

test("For you list (brook 11-03): no header; under 24 h inline; every open row listed; no '·'", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),r=(id,h)=>({id,kind:"card",who:"W"+id,gist:"G"+id,full:"F"+id,source:"WeChat",at:now-h*3600e3,urgent:false});
 assert.deepEqual(forYouLines([r("a",1)],undefined,false,false,now),["Wa  Ga"],"one row, no blank lines");
 assert.deepEqual(forYouLines([r("a",1),r("b",30),r("c",80)],undefined,false,false,now),["Wa  Ga","Wb  Gb","Wc  Gc"],"every row its own line (brook 11-08)");
 assert.deepEqual(forYouLines([r("b",30),r("c",80)],undefined,false,false,now),["Wb  Gb","Wc  Gc"]);
 assert.deepEqual(forYouLines([r("a",1),r("e",30)],"e",false,false,now),["Today","   Wa  Ga","Older","›  We  Ge","enter do  space mark  s show  d drop  u undo  esc"],"↓ popup reaches older rows");
 for (const l of forYouLines([r("a",1),r("b",30)],undefined,false,false,now)) assert.doesNotMatch(l,/·/);
});

test("Mac choose mode: d or Backspace removes the selected row (live ask off live.json, card done via hub), header says 'removed, u undo', u restores, height stays 2", async t => {
 const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"Ask a"});addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Ask b"});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 const sel=()=>live().find(l=>l.startsWith("›"));
 f.key("\x1b[B");assert.match(live().at(-1),/d drop/);
 assert.deepEqual(f.key("d"),{consume:true});assert.equal(live().at(-1),"Drop 1? y/n");assert.equal(readLive(d).length,2);f.key("y");
 let v=live();assert.equal(v.at(-1),"removed, u undo");assert.match(sel(),/Ask a/,"selection moves to the next item");
 f.key("u");assert.match(sel(),/Ask b/,"undo restores and reselects it");
 assert.equal(readLive(d).length,2,"nothing written before the undo window ends");
 f.key("\x7f");f.key("y");assert.match(sel(),/Ask a/);f.key("\x1b[C");f.key("d");f.key("y");
 f.pi.handlers.session_shutdown.forEach(fn=>fn({},f.ctx));
 assert.deepEqual(readLive(d).map(a=>a.why),["Ask a"],"Backspace removed b for good");
 assert.deepEqual(f.answers,[["c",{answer:"no"}]],"card row: dropped (dismissed, logged) through the hub");
 assert.deepEqual(f.pi.sent,[],"remove never sends anything");
});

test("Mac list s shows the card's plain detail (title, source, prepared, notes), no option list; Esc back to the 2-line list", async t => {
 const d=tmp(loop("c"));
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 f.key("\x1b[B");const list=live();f.key("s");const v=live();
 assert.equal(v[0],"esc back");assert.match(v.join("\n"),/Loop c/);assert.doesNotMatch(v.join("\n"),/Do it here|Discuss|Later|Not important/);
 for (const l of v) assert.ok(l.length<=72);
 f.key("\x1b");assert.deepEqual(live(),list);assert.deepEqual(f.pi.sent,[]);assert.equal(f.notes.find(n=>n.title),undefined);
});

test("For you list (brook 11-03): overdue rows lead and read 'overdue'; due today reads 'due today HH:MM'", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=new Date(2026,10,3,12,0).getTime(),h=3600e3;
 const r=(id,ago,due)=>({id,kind:"card",who:"W"+id,gist:"G"+id,full:"F"+id,source:"WeChat",at:now-ago*h,urgent:false,...(due?{due}:{})});
 const late=r("late",40,"2026-11-02"), today=r("today",2,new Date(2026,10,3,18,0).toISOString()), fresh=r("fresh",1), dayOnly=r("day",3,"2026-11-03"), later=r("later",4,"2026-11-09");
 assert.deepEqual(forYouLines([fresh,today,dayOnly,later,late],undefined,false,false,now),["Wlate  Glate, overdue","Wfresh  Gfresh","Wtoday  Gtoday, due today 18:00","Wday  Gday, due today","Wlater  Glater, due 2026-11-09"],"overdue first, even when older than 24 h");
 assert.deepEqual(forYouLines([dayOnly,later],undefined,false,false,now),["Wday  Gday, due today","Wlater  Glater, due 2026-11-09"]);
});

test("For you ↓ popup (brook 11-03): a card due later today sits under Today whatever its age, and inline in the strip", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=new Date(2026,10,3,12,0).getTime(),h=3600e3;
 const r=(id,ago,due)=>({id,kind:"card",who:"W"+id,gist:"G"+id,full:"F"+id,source:"WeChat",at:now-ago*h,urgent:false,...(due?{due}:{})});
 const old=r("old",50), dueToday=r("dt",50,"2026-11-03");
 assert.deepEqual(forYouLines([old,dueToday],"old",false,false,now),["Today","   Wdt  Gdt, due today","Older","›  Wold  Gold","enter do  space mark  s show  d drop  u undo  esc"]);
 assert.deepEqual(forYouLines([old,dueToday],undefined,false,false,now),["Wdt  Gdt, due today","Wold  Gold"]);
});

test("For you strip (brook 11-03): For you's own cards show the text alone; other senders keep their name", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),r=(id,who)=>({id,kind:"card",who,gist:"G"+id,full:"F",source:"WeChat",at:now-3600e3,urgent:false});
 assert.deepEqual(forYouLines([r("a","For you"),r("b","Parker")],undefined,false,false,now),["Ga","Parker  Gb"]);
});

test("For you strip (pix 3829e64): an urgent live ask leads and reads 'urgent'; the ↓ popup groups it under Urgent", async () => {
 const { forYouLines } = await import("../plugins/foryou/for-you-list.ts");
 const now=Date.now(),a=(id,ago,urgent)=>({id,kind:"ask",who:"W"+id,gist:"G"+id,full:"F",source:"WeChat",at:now-ago*3600e3,urgent});
 const rows=[a("new",1,false),a("hot",2,true),a("old",30,true)];
 assert.deepEqual(forYouLines(rows,undefined,false,false,now),["Whot  Ghot, urgent","Wold  Gold, urgent","Wnew  Gnew"],"urgent first, even if older than 24 h");
 assert.deepEqual(forYouLines(rows,"new",false,false,now).slice(0,4),["Urgent","   Whot  Ghot, urgent","   Wold  Gold, urgent","Today"]);
});

test("Mac card pick (brook 11-03): edited text in the input becomes his own answer; deleting the ↳ makes it a normal message and the card stays", async t => {
 const d=tmp(loop("a"));
 const f=await liveKeyboard(t,d);
 f.key("\x1b[B");f.key("\r");assert.equal(f.ctx.ui.editor,"↳ Do it: Loop a");
 await sendEditor(f.pi,f.ctx,"↳ Do it, but ask Chen Kai first");await new Promise(r=>setTimeout(r,10));
 assert.deepEqual(f.answers,[["a",{answer:"else",text:"Do it, but ask Chen Kai first"}]]);
 f.key("\x1b[B");f.key("\r");
 assert.equal(await sendEditor(f.pi,f.ctx,"just chatting"),undefined,"a normal message");
 assert.equal(f.answers.length,1,"the card stays");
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

test("Mac ↓ popup (brook 11-03): Space marks rows (✓); Enter puts every marked one into the input, one '↳' line each; his one instruction goes to all", async t => {
 const { addLive, readLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"Ask a"});addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Ask b"});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 f.key("\x1b[B");f.key(" ");f.key("\x1b[B");f.key("\x1b[B");f.key(" ");
 const v=live();assert.deepEqual(v.filter(l=>l[1]==="✓").map(l=>l.slice(3)),["B  Ask b","Noel  Loop c"]);assert.match(v.at(-1),/^2 marked   enter do all/);
 f.key(" ");f.key(" ");f.key("\r");
 assert.equal(f.ctx.ui.editor,"↳ Reply: B: Ask b\n↳ Do it: Loop c","one line per marked card");assert.deepEqual(f.pi.sent,[]);assert.deepEqual(f.answers,[]);
 await sendEditor(f.pi,f.ctx,"↳ Reply: B: Ask b\n↳ Do it: Loop c\nwait until Friday for both");await new Promise(r=>setTimeout(r,10));
 assert.match(f.pi.sent[0],/Ask b[\s\S]*brook's instruction: wait until Friday for both/);
 assert.deepEqual(f.answers,[["c",{answer:"else",text:"wait until Friday for both"}]]);
 assert.deepEqual(readLive(d).map(a=>a.why),["Ask a"],"unmarked untouched");
});

test("Mac ↓ popup: d asks 'Drop N? y/n' for all marked rows; anything but y keeps them; y drops them, logged and reversible", async t => {
 const { addLive, readLive, restoreLive } = await import("../plugins/foryou/live-strip.ts");
 const { restoreItem } = await import("../plugins/foryou/proactive-store.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: A",sourceKey:"wechat:a",why:"Ask a"});const b=addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Ask b"});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 f.key("\x1b[B");f.key(" ");f.key("\x1b[B");f.key(" ");f.key("d");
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

test("Mac ↓ popup: Enter on several marked rows answers them as ONE batch to the hub (one message to For you), his instruction once", async t => {
 const { addLive } = await import("../plugins/foryou/live-strip.ts");
 const d=tmp(loop("c"));addLive(d,{source:"WeChat: B",sourceKey:"wechat:b",why:"Ask b"});
 const batches=[];const f=await liveKeyboard(t,d,"",async (items,text)=>(batches.push([items,text]),"ok"));
 f.key("\x1b[B");f.key(" ");f.key("\x1b[B");f.key(" ");f.key("\r");
 await sendEditor(f.pi,f.ctx,f.ctx.ui.editor+"\nboth by Friday");await new Promise(r=>setTimeout(r,10));
 assert.equal(batches.length,1,"one batch");assert.deepEqual(batches[0][0].map(i=>i.kind).sort(),["card","live"]);assert.equal(batches[0][1],"both by Friday");
 assert.deepEqual(f.pi.sent,[],"no per-row messages");assert.deepEqual(f.answers,[],"no per-card answers");
});

test("two states only, Do or Close (brook 11-08): × and an old 'later' close; the 6 h stale park goes back to needs-you, never 'later'", async () => {
	const { readFileSync } = await import("node:fs");
	const d = tmp(loop("x"));
	assert.ok(answerCard("x", "later", { dir: d }));
	assert.equal(inbox(d).find(i => i.id === "x").status, "dismissed");
	const { CARD_NO } = await import("../plugins/foryou/index.ts");
	assert.ok(CARD_NO);
	const idx = await import("../plugins/foryou/index.ts");
	assert.equal(idx.CARD_LATER, undefined, "no Later in the Mac picker");
	const daemon = readFileSync(new URL("../plugins/foryou/daemon.ts", import.meta.url), "utf8");
	assert.doesNotMatch(daemon, /status: "later"/, "the stale park never writes later");
	const web = readFileSync(new URL("../plugins/remote/remote-web.ts", import.meta.url), "utf8");
	assert.doesNotMatch(web, /data-strip-act="later"|data-live-act="later"|\['later','Later'\]/, "no Later on the phone strip, cards or filter");
});

test("memory proposals reach brook (11-08): one 'N memory changes to decide' row; Enter walks each with Save / Don't save", async t => {
 const { proposeMemory, listProposals } = await import("../plugins/foryou/memory-proposals.ts");
 const d=tmp(loop("a"));
 proposeMemory(d,{by:"news-infra",change:{type:"card-edit",card:"index",add:["likes tables"],remove:[]}});
 proposeMemory(d,{by:"daemon",change:{type:"card-edit",card:"index",add:["skip"],remove:[]}});
 const f=await liveKeyboard(t,d);
 const live=()=>f.widgets.filter(([k])=>k==="foryou-live").at(-1)[1]?.slice(1);
 assert.ok(live().some(l=>/2 memory changes to decide/.test(l)),JSON.stringify(live()));
 // Walk to the memory row and press Enter: a Save / Don't save picker per proposal.
 const picks=["Save","Don't save"];f.ctx.ui.select=async(title,options)=>{f.notes.push({title,options});return picks.shift()};
 f.key("\x1b[B");for(let i=0;i<5&&!live().find(l=>l.startsWith("›"))?.includes("memory");i++)f.key("\x1b[B");
 f.key("\r");await new Promise(r=>setTimeout(r,20));
 const asked=f.notes.filter(n=>n.options);assert.equal(asked.length,2);assert.deepEqual(asked[0].options,["Save","Don't save"]);assert.match(asked[0].title,/news-infra[\s\S]*\+ likes tables/);
 assert.equal(listProposals(d).length,0);
 assert.match(readFileSync(join(d,"memory","index.md"),"utf8"),/likes tables/);
 assert.doesNotMatch(readFileSync(join(d,"memory","index.md"),"utf8"),/skip/);
 assert.ok(!live()?.some(l=>/memory change/.test(l)),"row gone once decided");
});
