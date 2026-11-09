// @area chat @speed slow
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
process.env.PIX_HOME = mkdtempSync(join(tmpdir(), "chat-knobs-")); // defaults, never brook's ~/.pix/knobs.json
const jiti = createJiti(import.meta.url);
const W = await jiti.import("../plugins/chat/waiting.ts");
const chat = await jiti.import("../plugins/chat/chat.ts");
const registerChat = await jiti.import("../plugins/chat/index.ts", { default: true });

const empty = { waits: [], notices: [] };
const H = 3600_000;

// Rule (brook, AGENTS.md before 11-09): wait=true marks that the sender expects an answer; the status row shows who it waits for.
test("waiting: ask/handoff start a wait, a reply ends it; notes and replies expect nothing", () => {
  let w = W.sentNote(empty, { thread: "t1", to: "pix", kind: "ask", at: 0 }, true);
  w = W.sentNote(w, { thread: "t2", to: "bench", kind: "handoff", at: 0 }, true);
  assert.equal(W.sentNote(empty, { thread: "t3", to: "pix", kind: "note" }, true), empty);
  assert.equal(W.sentNote(empty, { thread: "t3", to: "pix", kind: "reply" }, true), empty);
  assert.equal(W.waitingText(w), "Waiting for pix, bench");
  w = W.receivedNote(w, { thread: "t1" });
  assert.equal(W.waitingText(w), "Waiting for bench");
  assert.equal(W.waitingText(W.receivedNote(w, { thread: "t2" })), undefined);
});

test("waiting: a running peer that exits shows 'X left' briefly, then clears", () => {
  let w = W.sentNote(empty, { thread: "t", to: "pix", kind: "ask", at: 0 }, true);
  w = W.tick(w, new Set(["pix"]), 60_000);
  assert.equal(W.waitingText(w), "Waiting for pix");
  w = W.tick(w, new Set(), 120_000);
  assert.equal(W.waitingText(w), "Waiting for pix", "a short absence (a Pix reload) is not leaving");
  w = W.tick(w, new Set(), 120_000 + W.GONE_GRACE_MS);
  assert.equal(W.waitingText(w), "pix left");
  assert.equal(W.waitingText(W.tick(w, new Set(), 120_000 + W.GONE_GRACE_MS + W.NOTICE_MS)), undefined);
});

test("brook 11-09 'make our whole mechanism more simple': a wait has no time limit; it ends on a reply, close, or the receiver leaving", () => {
  let w = W.sentNote(empty, { thread: "t", to: "pix", kind: "ask", at: 0 }, false);
  w = W.tick(w, new Set(), 30 * 24 * H);
  assert.equal(W.waitingText(w), "Waiting for pix", "still waiting after a month (wait.noReplyMin and giveUpMin are gone)");
  assert.equal(W.waitingText(W.receivedNote(w, { thread: "t" })), undefined);
});

test("chat plugin: sending an ask shows 'Waiting for pix', survives reload, clears on the reply", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-wait-"));
  process.env.PIX_CHAT_DIR = root;
  t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "pix", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const start = () => {
    const handlers = {}, tools = {}, status = new Map();
    const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "for-you" };
    registerChat(pi);
    const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
    for (const f of handlers.session_start) f({}, ctx);
    return { tools, status, ctx, stop: () => { for (const f of handlers.session_shutdown) f({}, ctx); } };
  };
  let s = start();
  await s.tools.chat.execute("1", { action: "send", to: "pix", kind: "ask", message: "status?" }, undefined, undefined, s.ctx);
  assert.equal(s.status.get("pix-chat-waits"), "pix (status?)", "an explicit kind:ask without check has no tick");
  assert.equal(s.status.get("pix-chat"), undefined, "not squeezed beside remote/memory");
  const file = W.waitingPath(root, "for-you");
  assert.ok(existsSync(file));
  // /reload: a fresh plugin instance reads the file back.
  s.stop(); s = start(); t.after(() => s.stop());
  assert.match(s.status.get("pix-chat-waits"), /^pix\b/);
  const thread = W.loadWaiting(file).waits[0].thread;
  chat.send("pix", "for-you", "reply", "all good", { thread, hop: 1 }, root);
  // 11-09 check-8: fs.watch can miss the event under load; the 5 s drain poll (chat.ts) is the promise, so wait 6 s, not 2.
  for (let i = 0; i < 300 && s.status.has("pix-chat-waits"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.status.get("pix-chat-waits"), undefined);
});

test("phone: a session waiting on another shows the same quiet 'Waiting for pix' in the list and the chat", async (t) => {
  const { chromium, devices } = await import("playwright");
  const { startRemoteHub } = await import("../plugins/remote/remote-hub.ts");
  const token = "chat-wait-token-1234567890";
  const home = mkdtempSync(join(tmpdir(), "chat-wait-hub-"));
  const hub = await startRemoteHub({ token, port: 0, home });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: "/y", busy: false, peerWait: "Waiting for pix", messages: [{ role: "user", text: "hi" }] }) });
  const list = await (await fetch(`${base}/api/sessions`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.find((s) => s.id === "s1").peerWait, "Waiting for pix");
  const browser = await chromium.launch({ headless: true, ...(process.env.PIX_TEST_BROWSER_PATH ? { executablePath: process.env.PIX_TEST_BROWSER_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"] });
  await page.addInitScript(() => { localStorage.pixRemoteSession = "s1"; });
  await page.goto(`${base}/#token=${token}`);
  // brook 11-02: idle, the wait shows on the one Thinking line in the chat, like the Mac's status row; nothing above the input.
  await page.locator("#thinking:not([hidden])").getByText("Waiting for pix").waitFor();
  assert.equal(await page.locator("#phoneWaits .sr-t").textContent(), "");
  assert.equal(await page.locator(".peer-wait-line").count(), 0);
  if (process.env.PIX_SHOT) await page.screenshot({ path: process.env.PIX_SHOT });
  await page.locator("#menu").click();
  // brook 11-09 later ("not text, just simple symbols"): the list row shows the spinner symbol for the wait.
  assert.equal(await page.locator('#sessions .row[data-id="s1"] .state.working').count(), 1);
});

test("real Pi session: an ask sent with the chat tool reaches the phone as peerWait; the reply clears it", async (t) => {
  const { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { InMemoryCredentialStore } = await import("@earendil-works/pi-ai");
  const { readFile } = await import("node:fs/promises");
  const { startRemoteHub } = await import("../plugins/remote/remote-hub.ts");
  const registerRemote = (await import("../plugins/remote/index.ts")).default;
  const dir = mkdtempSync(join(tmpdir(), "chat-wait-rt-")), root = join(dir, "chat");
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "pix", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const probe = await startRemoteHub({ token: "x".repeat(24), port: 0 }); const port = probe.port; await probe.close();
  const tokenPath = join(dir, "token");
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false });
  await modelRuntime.setRuntimeApiKey("anthropic", "test-only");
  const model = modelRuntime.getModels("anthropic")[0];
  const sessionManager = SessionManager.inMemory(dir);
  const createRuntime = async ({ cwd, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir: dir, settingsManager, modelRuntime, resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => registerRemote(pi, { port, tokenPath, relayUrl: "" }), pi => registerChat(pi)] } });
    return { ...(await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, tools: [] })), services, diagnostics: services.diagnostics };
  };
  const runtime = await createAgentSessionRuntime(createRuntime, { cwd: dir, agentDir: dir, sessionManager });
  await runtime.session.bindExtensions({ mode: "rpc", commandContextActions: { waitForIdle: () => runtime.session.waitForIdle(), newSession: async () => ({ cancelled: true }), fork: async () => ({ cancelled: true }), navigateTree: async () => ({ cancelled: true }), switchSession: async () => ({ cancelled: true }), reload: async () => {} } });
  t.after(async () => { await runtime.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); await runtime.dispose(); });
  await runtime.session.prompt("/rc tailnet");
  const headers = { authorization: `Bearer ${(await readFile(tokenPath, "utf8")).trim()}` };
  const id = runtime.session.sessionManager.getSessionId();
  const get = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/sessions/${id}`, { headers })).json(); } catch { return {}; } };
  const until = async (p, what) => { for (let i = 0; i < 200; i++) { const s = await get(); if (p(s)) return s; await new Promise(r => setTimeout(r, 50)); } assert.fail(what); };
  const tool = runtime.session.extensionRunner.getAllRegisteredTools().find(x => x.definition.name === "chat").definition;
  const me = chat.board(root).find(x => x.name !== "pix").name;
  await tool.execute("1", { action: "send", to: "pix", kind: "ask", message: "status?" }, undefined, undefined, { cwd: dir });
  await until(s => s.peerWait === "Waiting for pix", "the phone sees the wait");
  const thread = W.loadWaiting(W.waitingPath(root, me)).waits[0].thread;
  chat.send("pix", me, "reply", "done", { thread, hop: 1 }, root);
  await until(s => !s.peerWait, "the reply clears it on the phone");
});

test("footer: each pending ask/handoff on its own line with what was asked and how long; gone when the reply arrives", () => {
  let w = { waits: [], notices: [] };
  w = W.sentNote(w, { thread: "t1", to: "mango-3", kind: "handoff", at: 0, message: "[4u] Please restyle leaderboard (Crew blue)\nmore detail" }, true);
  w = W.sentNote(w, { thread: "t2", to: "mango-2", kind: "ask", at: 60 * 60_000 }, true);
  assert.equal(W.waitingLines(w, 72 * 60_000), "mango-3 (restyle leaderboard (Crew blue)), mango-2", "distinct sessions, one short form (brook 11-04)");
  assert.equal(W.noticeText(w), undefined, "waits are not squeezed beside remote/memory");
  assert.equal(W.waitingLines(W.receivedNote(W.receivedNote(w, { thread: "t1" }), { thread: "t2" })), undefined, "line hidden when nothing is pending");
  assert.equal(W.gist("x".repeat(80)).length, 40);
  assert.equal(W.gist("[chat handoff from session \"for-you\", thread c26d4060]\n\nbrook feedback on the footer waits line (0f8646e), screenshot /x.png:\n1. Move the waits line"), "Move the waits line");
  assert.equal(W.gist("Feedback from brook on the artifacts (thread 246b7aad). He clicked the footer item and it opened the hub."), "He clicked the footer item and it opene…");
  assert.equal(W.gist("brook's request (low-risk Pix UI, already approved): in the footer, move waits to their own line."), "in the footer, move waits to their own…");
  assert.equal(W.gist("anything long here", "restyle leaderboard"), "restyle leaderboard", "an explicit label wins");
});

test("check schedule: a handoff checks exponentially from 15 min; a due check wakes the sender once and moves on; the footer shows the next check", () => {
  const M = 60_000;
  assert.equal(W.checkFor("note"), undefined, "notes never check");
  assert.equal(W.checkFor("ask"), undefined, "asks are off by default");
  const c = W.checkFor("handoff", undefined, undefined, 0);
  assert.deepEqual(c, { mode: "exponential", every: 15 * M, n: 0, next: 15 * M });
  assert.deepEqual([0, 1, 2, 3].map(n => W.checkDelay({ mode: "exponential", every: 10 * M }, n) / M), [10, 20, 40, 60], "10, 20, 40, then capped at 60");
  assert.deepEqual([0, 3].map(n => W.checkDelay({ mode: "fixed", every: 10 * M }, n) / M), [10, 10]);
  let w = W.sentNote(empty, { thread: "t", to: "mango-2", kind: "handoff", at: 0, label: "vLLM batching", check: c }, true);
  const peers = new Map([["mango-2", "busy"]]);
  let r = W.tick(w, peers, 14 * M); assert.deepEqual(r.wakes, []);
  r = W.tick(r, peers, 15 * M);
  assert.equal(r.wakes.length, 1);
  assert.match(r.wakes[0], /^Check on vLLM batching \(thread t, to mango-2\): no reply for 15 min\. It is busy/);
  assert.equal(r.waits[0].check.next, 45 * M, "next check 30 min later");
  assert.deepEqual(W.tick(r, peers, 16 * M).wakes, [], "one wake per due check");
  assert.match(W.waitingLines(r, 15 * M), /^mango-2 \(vLLM batching\), next check \d\d:\d\d$/);
  assert.equal(W.waitingLines(W.receivedNote(r, { thread: "t" })), undefined, "a reply ends the checks");
});

test("check schedule: the receiver exiting, or going idle after working without replying, wakes the sender right away", () => {
  const M = 60_000, c = W.checkFor("handoff", "fixed", 30, 0);
  const w = W.sentNote(empty, { thread: "t", to: "pix", kind: "handoff", at: 0, check: c }, true);
  const gone = W.tick(W.tick(w, new Map(), 2 * M), new Map(), 2 * M + W.GONE_GRACE_MS);
  assert.match(gone.wakes[0], /pix left without replying/); assert.equal(gone.waits.length, 0);
  let r = W.tick(w, new Map([["pix", "busy"]]), M);
  r = W.tick(r, new Map([["pix", "idle"]]), 2 * M); assert.deepEqual(r.wakes, [], "a short idle is grace");
  r = W.tick(r, new Map([["pix", "idle"]]), 3 * M); assert.match(r.wakes[0], /pix stopped working without replying/);
  assert.deepEqual(W.tick(r, new Map([["pix", "idle"]]), 4 * M).wakes, [], "said once");
  // Without a schedule nothing wakes (only the quiet footer notice).
  assert.deepEqual(W.tick(W.tick(W.sentNote(empty, { thread: "u", to: "pix", kind: "ask", at: 0 }, true), new Map(), M), new Map(), M + W.GONE_GRACE_MS).wakes, []);
});

test("chat plugin: a handoff carries a check schedule; when the receiver leaves without replying, the sender is woken with 'Check on …'", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-check-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "mango-2", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "", claims: [] }, () => {}, root);
  const handlers = {}, tools = {}, status = new Map(), sent = [];
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const r = await tools.chat.execute("1", { action: "send", to: "mango-2", kind: "handoff", message: "batch it", label: "vLLM batching", checkMinutes: 10 }, undefined, undefined, ctx);
  assert.match(r.content[0].text, /one shared tick, next \d\d:\d\d/);
  assert.match(status.get("pix-chat-waits"), /^mango-2 \(vLLM batching\), next check \d\d:\d\d$/);
  assert.equal(W.loadWaiting(W.waitingPath(root, "for-you")).waits[0].check.every, 600_000);
  peer.close();
  // The plugin's own tick (every 30 s) notices; trigger it the way a reload would. A short absence is grace (a Pix reload).
  for (const f of handlers.session_start) f({}, ctx);
  assert.ok(!sent.some(x => x.m.customType === "pix-chat-check"), "seconds off the board is not leaving");
  const f0 = W.waitingPath(root, "for-you"), w0 = W.loadWaiting(f0);
  W.saveWaiting(f0, { ...w0, waits: w0.waits.map(x => ({ ...x, goneSince: Date.now() - W.GONE_GRACE_MS - 1 })) });
  for (const f of handlers.session_start) f({}, ctx);
  const wake = sent.find(x => x.m.customType === "pix-chat-check");
  assert.ok(wake, "the sender is woken");
  assert.match(wake.m.content, /^Check on vLLM batching \(thread \w+, to mango-2\): mango-2 left without replying/);
  assert.equal(wake.o.triggerTurn, true);
});

// Updated brook 11-09 20:05: ANY message from the peer after the ask closes its waits (no 30-min / reply-kind limit).
test("stale waits: a message from the same peer on another thread closes its waits sent before it; close by hand; no duplicate 'No reply' notice", () => {
  const M = 60_000;
  let w = W.sentNote(empty, { thread: "a", to: "mango-2", kind: "handoff", at: 0, label: "model-server watchdog" }, true);
  w = W.sentNote(w, { thread: "b", to: "mango-2", kind: "handoff", at: 50 * M, label: "fresh" }, true);
  w = W.sentNote(w, { thread: "c", to: "pix", kind: "ask", at: 0 }, true);
  w = W.receivedNote(w, { thread: "z", from: "mango-2", kind: "chat", at: 40 * M });
  assert.deepEqual(w.waits.map(x => x.thread), ["b", "c"], "the mango-2 wait sent before it closes; the later one stays");
  assert.deepEqual(W.closeWaits(w, "b").w.waits.map(x => x.thread), ["c"]);
  assert.deepEqual(W.closeWaits(w, "pix").w.waits.map(x => x.thread), ["b"]);
  assert.deepEqual(W.closeWaits(w, "all").w.waits, []);
  assert.equal(W.noticeText({ waits: [{ thread: "b", to: "mango-2", kind: "ask", at: 0, live: true }], notices: [{ thread: "x", text: "No reply from mango-2", at: 0 }] }), undefined);
  assert.equal(W.noticeText({ waits: [], notices: [{ thread: "x", text: "No reply from mango-2", at: 0 }] }), "No reply from mango-2");
});

test("regression: a non-waking note shows when it arrives (no turn), not after brook's next message", async () => {
  const { noteDelivery } = await import("../plugins/chat/index.ts");
  assert.deepEqual(noteDelivery(false), { triggerTurn: false });
  assert.notEqual(noteDelivery(false).deliverAs, "nextTurn");
  assert.deepEqual(noteDelivery(true), { triggerTurn: true, deliverAs: "steer" });
});

test("chat is chat: one kind, every message wakes; wait=true keeps the sender waiting; old kinds still map", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-one-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const { wakes, KINDS } = chat;
  assert.equal(wakes({ kind: "note", hop: 0 }), true, "old notes wake too");
  assert.equal(wakes({ kind: "chat", hop: 3 }), false, "hop limit still stops loops");
  assert.ok(KINDS.includes("chat"));
  const peer = chat.join_({ name: "news-docs", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {}, status = new Map();
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "for-you" });
  const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const send = (p) => tools.chat.execute("1", { action: "send", to: "news-docs", message: "please deploy", ...p }, undefined, undefined, ctx);
  assert.match((await send({})).content[0].text, /^Sent to news-docs/);
  assert.equal(W.loadWaiting(W.waitingPath(root, "for-you")).waits.length, 1, "a new message waits by default");
  await send({ message: "FYI: deployed", wait: false });
  assert.equal(W.loadWaiting(W.waitingPath(root, "for-you")).waits.length, 1, "an FYI adds no wait");
  const r = await send({ kind: "note" });
  assert.equal(r.details.sent.kind, "chat", "old kind maps to chat");
});

test("send defaults (brook 11-04): a new message waits on the one shared 15-min tick, a thread reply does not, wait=false opts out", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-default-"));
  process.env.PIX_CHAT_DIR = root;
  t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "pix", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {};
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus() {} } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const waits = () => W.loadWaiting(W.waitingPath(root, "for-you")).waits;
  const out = await tools.chat.execute("1", { action: "send", to: "pix", message: "please do X" }, undefined, undefined, ctx);
  assert.equal(waits().length, 1, "new message waits");
  assert.deepEqual([waits()[0].check.mode, waits()[0].check.every], ["steps", 30 * 60_000], "30 then 60 minutes, then the model chooses (hardcoded, brook 11-09)");
  assert.equal(waits()[0].check.next - waits()[0].at, 30 * 60_000);
  assert.match(out.content[0].text, /one shared tick, next \d\d:\d\d/);
  // A second wait to another session joins the same next check, even when sent later.
  const peer2 = chat.join_({ name: "pix-bell", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer2.close());
  await new Promise(r => setTimeout(r, 5));
  await tools.chat.execute("1b", { action: "send", to: "pix-bell", message: "and Y" }, undefined, undefined, ctx);
  assert.equal(new Set(waits().map(x => x.check.next)).size, 1, "one check time for every wait");
  const two = waits().filter(x => x.to === "pix-bell"); W.saveWaiting(W.waitingPath(root, "for-you"), { waits: waits().filter(x => x.to !== "pix-bell"), notices: [] });
  assert.equal(two.length, 1);
  await tools.chat.execute("2", { action: "send", to: "pix", message: "FYI: shipped", wait: false }, undefined, undefined, ctx);
  assert.equal(waits().length, 1, "an FYI does not wait");
  await tools.chat.execute("3", { action: "send", to: "pix", message: "answer", thread: "other-thread" }, undefined, undefined, ctx);
  assert.equal(waits().length, 1, "a thread reply does not wait");
  assert.match(tools.chat.description, /new message.*waits by default/);
  // After the defaults, the agent picks with action=check.
  const th = waits()[0].thread;
  assert.match((await tools.chat.execute("4", { action: "check", thread: th }, undefined, undefined, ctx)).content[0].text, /needs thread and checkMinutes/);
  assert.match((await tools.chat.execute("5", { action: "check", thread: th, checkMinutes: 45 }, undefined, undefined, ctx)).content[0].text, /Next check in 45 min/);
  assert.deepEqual([waits()[0].check.mode, waits()[0].check.every], ["fixed", 45 * 60_000]);
  await tools.chat.execute("6", { action: "check", thread: th, check: "off" }, undefined, undefined, ctx);
  assert.equal(waits().length, 1); assert.equal(waits()[0].check, undefined, "off: still waiting, no checks");
  assert.ok(tools.chat.parameters.properties.action.enum.includes("check"));
});

test("checks due within 2 min of each other wake the sender once, listing them all; 10 min apart stay separate", () => {
  const M = 60_000, peers = new Map([["a", "busy"], ["b", "idle"], ["c", "busy"]]);
  const at = (to, next) => ({ thread: `t-${to}`, to, kind: "ask", at: 0, label: `job ${to}`, check: { mode: "fixed", every: 15 * M, n: 0, next } });
  let w = empty;
  for (const [to, next] of [["a", 15 * M], ["b", 15 * M + 40_000], ["c", 15 * M + 90_000]]) w = W.sentNote(w, at(to, next), true);
  let r = W.tick(w, peers, 15 * M);
  assert.equal(r.wakes.length, 1, "one wake");
  assert.match(r.wakes[0], /^3 checks due together:/);
  for (const t of ["t-a", "t-b", "t-c"]) assert.match(r.wakes[0], new RegExp(`thread ${t}`));
  assert.match(r.wakes[0], /to b\): no reply for 15 min\. It is idle/);
  assert.ok(r.waits.every(x => x.check.next >= 30 * M), "all rescheduled");
  assert.deepEqual(W.tick(r, peers, 16 * M + 30_000).wakes, [], "no stragglers");
  // Waits already on separate times (made before the shared schedule) still fire separately.
  w = { waits: [["a", 15 * M], ["b", 25 * M]].map(([to, next]) => ({ ...at(to, next), what: `job ${to}`, live: true })), notices: [] };
  r = W.tick(w, peers, 15 * M);
  assert.equal(r.wakes.length, 1); assert.match(r.wakes[0], /^Check on job a/);
  assert.equal(r.waits.find(x => x.to === "b").check.next, 30 * M, "after a check, all move to one shared time");
});

test("waits in one session share one check schedule: new checks snap to the pending one; after it fires, one common next time; the footer shows it once", () => {
  const M = 60_000, peers = new Map([["a", "busy"], ["b", "busy"], ["c", "idle"]]);
  let w = empty;
  w = W.sentNote(w, { thread: "ta", to: "a", kind: "ask", at: 0, label: "A", check: W.checkFor("ask", "exponential", 5, 0) }, true);
  w = W.sentNote(w, { thread: "tb", to: "b", kind: "ask", at: 2 * M, label: "B", check: W.checkFor("ask", "exponential", 15, 2 * M) }, true);
  w = W.sentNote(w, { thread: "tc", to: "c", kind: "ask", at: 4 * M, label: "C", check: W.checkFor("ask", "fixed", 10, 4 * M) }, true);
  assert.deepEqual(new Set(w.waits.map(x => x.check.next)), new Set([5 * M]), "one shared next check");
  assert.match(W.waitingLines(w), /^a \(A\), b \(B\), c \(C\), next check \d\d:\d\d$/);
  assert.doesNotMatch(W.waitingLines(w), /·/);
  const r = W.tick(w, peers, 5 * M);
  assert.equal(r.wakes.length, 1);
  assert.match(r.wakes[0], /^3 checks due together/);
  assert.deepEqual(new Set(r.waits.map(x => x.check.next)), new Set([15 * M]), "one shared next time (the shortest backoff: 10 min)");
});

test("default checks for a new message: 30, 60 min (hardcoded, brook 11-09), then the agent picks the next (or off); shared time and batching still apply", async () => {
  const M = 60_000, peers = new Map([["a", "busy"], ["b", "busy"]]);
  const S = await import("../plugins/core/check-schedule.ts");
  const c = S.makeCheck("steps", undefined, 0);
  assert.equal(c.next, 30 * M);
  let w = W.sentNote(empty, { thread: "ta", to: "a", kind: "ask", at: 0, label: "A", check: c }, true);
  let r = W.tick(w, peers, 30 * M); assert.equal(r.wakes.length, 1); assert.equal(r.waits[0].check.next, 90 * M, "then 60 min");
  assert.doesNotMatch(r.wakes[0], /pick the next/);
  r = W.tick(r, peers, 90 * M);
  assert.match(r.wakes[0], /pick the next one with chat action=check thread=ta checkMinutes=N, or check=off/);
  assert.equal(r.waits[0].check.ask, true, "no next check until the agent picks");
  assert.deepEqual(W.tick(r, peers, 600 * M).wakes.filter(x => /no reply/.test(x)), [], "no more automatic checks");
  assert.equal(W.waitingLines(r), "a (A)", "no check time when none is scheduled");
  // A new wait does not snap to a wait with no check time.
  let w2 = W.sentNote(r, { thread: "tb", to: "b", kind: "ask", at: 96 * M, label: "B", check: S.makeCheck("steps", undefined, 96 * M) }, true);
  assert.equal(w2.waits.find(x => x.thread === "tb").check.next, 126 * M);
  // The agent picks 30 min: fixed every 30 from then on.
  const picked = W.setCheck(r, "ta", 30, 40 * M);
  assert.equal(picked.found, true); assert.deepEqual([picked.w.waits[0].check.next, picked.w.waits[0].check.mode], [70 * M, "fixed"]);
  let r2 = W.tick(picked.w, peers, 70 * M); assert.equal(r2.wakes.length, 1); assert.equal(r2.waits[0].check.next, 100 * M);
  // Or off: still waiting, no checks.
  const off = W.setCheck(r, "ta", "off", 40 * M).w;
  assert.equal(off.waits.length, 1); assert.equal(off.waits[0].check, undefined);
  assert.equal(W.setCheck(r, "nope", 5).found, false);
});

test("hop cap: a capped reply that answers an open wait still wakes the waiter; without a wait it does not (brook 11-03)", async () => {
  const { wakeFor, format, noteDelivery } = await import("../plugins/chat/index.ts");
  const { MAX_HOPS } = await import("../plugins/chat/chat.ts");
  const capped = { kind: "chat", from: "pix", thread: "t1", hop: MAX_HOPS, text: "done" };
  const open = [{ thread: "t1", to: "pix" }];
  assert.equal(wakeFor(capped, open), true, "capped thread + open wait -> wake");
  assert.deepEqual(noteDelivery(wakeFor(capped, open)), { triggerTurn: true, deliverAs: "steer" });
  assert.equal(wakeFor(capped, []), false, "capped thread, no wait -> no wake (loop guard)");
  assert.equal(wakeFor(capped, [{ thread: "other" }]), false, "a wait on another thread does not count");
  assert.equal(wakeFor({ ...capped, hop: 0 }, []), true, "under the cap every message wakes");
  assert.match(format(capped, true), /woke you[\s\S]*do not reply on it/, "the waiter is told not to re-reply");
  assert.match(format(capped, false), /did not wake you/);
});

// brook 11-04: 4u handed work out, then talked on the same threads ("results to this thread"). Replies default to
// wait=false and the thread hit the reply cap, so waiting.json had 0 waits and the goal woke itself to say "still waiting".
test("goal on: a reply on a thread I started keeps a wait; a capped reply on it keeps the wait open; goal off: unchanged", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-deleg-"));
  process.env.PIX_CHAT_DIR = root;
  t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "news-running", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const { createEventBus } = await import("@earendil-works/pi-coding-agent");
  const { BACKGROUND_STATE_QUERY, backgroundState } = await jiti.import("../plugins/core/background-state.ts");
  const handlers = {}, tools = {}, sent = [], events = createEventBus();
  let goal = true;
  events.on(BACKGROUND_STATE_QUERY, q => { q.goal = { id: "g", active: goal }; });
  const pi = { events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: false };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const file = W.waitingPath(root, "for-you"), waits = () => W.loadWaiting(file).waits;
  const run = (p) => tools.chat.execute("1", { action: "send", to: "news-running", ...p }, undefined, undefined, ctx);
  const first = await run({ message: "Run the eval; results to this thread.", wait: false });
  const thread = first.details.sent.thread;
  assert.equal(waits().length, 1, "handed-off work waits even with wait=false (brook 11-09)");
  W.saveWaiting(file, { waits: [], notices: [] });
  await run({ message: "Also add the Jan 1 numbers.", thread });
  assert.deepEqual(waits().map(x => x.thread), [thread], "goal on: replying on my delegated thread keeps a wait");
  assert.equal(backgroundState(pi).waits, 1, "the goal sees it as pending work");
  // Their capped reply ("still running, results later") settles the normal wait; the delegated wait stays open.
  chat.send("news-running", "for-you", "chat", "Still running, results later.", { thread, hop: 3 }, root);
  // fs.watch can miss an event under load; chat.ts then drains on its 5s poll, so wait past one poll.
  for (let i = 0; i < 300 && !sent.length; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(sent.length, 1);
  assert.deepEqual(waits().map(x => [x.thread, x.to]), [[thread, "news-running"]], "capped reply keeps the wait");
  // A further message on the thread is their final answer: it wakes me and ends the wait.
  chat.send("news-running", "for-you", "chat", "Done: 82.1.", { thread, hop: 4 }, root);
  for (let i = 0; i < 300 && sent.length < 2; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(sent.length, 2); assert.equal(sent[1].o.triggerTurn, true);
  // Each capped message still re-arms the wait: the goal keeps holding until I close it (chat close) or it times out.
  W.saveWaiting(file, { waits: [], notices: [] });
  // Goal off: replies stay fire-and-forget.
  goal = false;
  await run({ message: "FYI", thread });
  assert.equal(waits().length, 0, "goal off: a reply does not wait");
  // A thread someone else started is never mine to wait on.
  goal = true;
  await run({ message: "ok", thread: "not-mine" });
  assert.equal(waits().length, 0);
});

// brook 11-04 (after 265a020): news-running's progress reply "(b) starts after (a), results later" settled 4u's wait,
// so the goal saw nothing pending and woke 5 times.
test("goal on: a progress reply on my delegated thread keeps the wait; the final answer ends it; keep=true holds through anything", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-prog-"));
  process.env.PIX_CHAT_DIR = root;
  t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "news-running", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const { createEventBus } = await import("@earendil-works/pi-coding-agent");
  const { BACKGROUND_STATE_QUERY } = await jiti.import("../plugins/core/background-state.ts");
  const handlers = {}, tools = {}, sent = [], events = createEventBus();
  events.on(BACKGROUND_STATE_QUERY, q => { q.goal = { id: "g", active: true }; });
  const pi = { events, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: false };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const file = W.waitingPath(root, "for-you"), waits = () => W.loadWaiting(file).waits;
  const arrive = async (text, thread, hop) => { const k = sent.length; chat.send("news-running", "for-you", "chat", text, { thread, hop }, root); for (let i = 0; i < 100 && sent.length === k; i++) await new Promise(r => setTimeout(r, 20)); };
  const { details } = await tools.chat.execute("1", { action: "send", to: "news-running", message: "Run (a) then (b); results to this thread." }, undefined, undefined, ctx);
  const thread = details.sent.thread;
  assert.equal(waits().length, 1);
  await arrive("(a) done: 71.2. (b) starts after (a), results later.", thread, 1);
  assert.deepEqual(waits().map(x => x.thread), [thread], "progress reply keeps the wait");
  await arrive("(b) done: 82.1. All finished.", thread, 2);
  assert.equal(waits().length, 0, "the final answer ends it");
  // keep=true: I hold it myself; even a final-sounding reply does not end it, chat close does.
  const second = (await tools.chat.execute("2", { action: "send", to: "news-running", message: "Run (c)." }, undefined, undefined, ctx)).details.sent.thread;
  assert.match((await tools.chat.execute("3", { action: "check", thread: second, keep: true }, undefined, undefined, ctx)).content[0].text, /Holding/);
  await arrive("Done.", second, 1);
  assert.deepEqual(waits().map(x => x.thread), [second]);
  await tools.chat.execute("4", { action: "close", thread: second }, undefined, undefined, ctx);
  assert.equal(waits().length, 0);
  // The phrase check itself.
  for (const s of ["results later", "still running", "(b) starts after (a)", "will report back", "跑完再发"]) assert.ok(W.promisesMore(s), s);
  for (const s of ["Done: 82.1.", "All finished, merged.", "No, that file is fine."]) assert.ok(!W.promisesMore(s), s);
});

// brook 11-04: four "no reply for 9/14/19/24 min" checks queued during one long turn arrived after the reply
// had already closed the wait.
test("chat plugin: due checks wait while this session works; a reply during the turn means no stale check after it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy-check-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "pix", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {}, sent = [];
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "pix-bell" };
  registerChat(pi);
  const ctx = { cwd: "/bell", hasUI: false };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const { details } = await tools.chat.execute("1", { action: "send", to: "pix", message: "may I add a line?", checkMinutes: 5 }, undefined, undefined, ctx);
  const me = "bell", file = W.waitingPath(root, me);
  const due = () => { const w = W.loadWaiting(file); w.waits[0].check.next = Date.now() - 1; W.saveWaiting(file, w); };
  const checks = () => sent.filter(x => x.m.customType === "pix-chat-check").length;
  for (const f of handlers.agent_start) f({}, ctx);
  due();
  for (const f of handlers.session_start) f({}, ctx);  // a tick mid-turn
  assert.equal(checks(), 0, "no check queued while working");
  chat.send("pix", me, "chat", "ok, go ahead", { thread: details.sent.thread, hop: 1 }, root);
  for (let i = 0; i < 100 && W.loadWaiting(file).waits.length; i++) await new Promise(r => setTimeout(r, 20));
  for (const f of handlers.agent_end) f({}, ctx);
  assert.equal(checks(), 0, "the reply closed the wait: nothing stale after the turn");
  // Without a reply, the due check fires right when the turn ends.
  await tools.chat.execute("2", { action: "send", to: "pix", message: "another", checkMinutes: 5 }, undefined, undefined, ctx);
  for (const f of handlers.agent_start) f({}, ctx);
  due();
  for (const f of handlers.session_start) f({}, ctx);
  assert.equal(checks(), 0);
  for (const f of handlers.agent_end) f({}, ctx);
  assert.equal(checks(), 1);
});

test("brook 11-04: 'No reply from X' never reaches the footer", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../plugins/chat/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(src, /setStatus\?\.\(WAIT_STATUS, noticeText/, "the chat plugin no longer puts notices in the footer");
});

test("waiting: a Pix reload (receiver off the board for seconds, then back) keeps the wait", () => {
  let w = W.sentNote(empty, { thread: "t", to: "pix", kind: "ask", at: 0, check: { mode: "steps", every: 900000, n: 0, next: 900000 } }, true);
  w = W.tick(w, new Set(["pix"]), 10_000);
  const gone = W.tick(w, new Set(), 20_000);
  assert.equal(gone.waits.length, 1); assert.deepEqual(gone.wakes, []);
  const back = W.tick(gone, new Set(["pix"]), 40_000);
  assert.equal(back.waits.length, 1); assert.equal(back.waits[0].goneSince, undefined);
});

test("a progress or ack reply keeps the wait row; the real answer ends it (brook 11-06: 'taking both' dropped 'Waiting on news-running')", () => {
  let w = W.sentNote({ waits: [], notices: [] }, { thread: "t1", to: "news-running", kind: "ask", at: 1, message: "two jobs" }, true);
  for (const text of ["Taking both.", "ok, on it", "Got it, I'll take both; results later.", "收到", "Still running, ETA 20 min."]) {
    const next = W.receivedProgress(w, { thread: "t1", text });
    assert.ok(next, text); assert.equal(next.waits.length, 1, text); assert.equal(next.waits[0].to, "news-running");
  }
  for (const text of ["Done: both fixed in abc123.", "Here are my notes on it: the file is fine.", "No, that file is fine."])
    assert.equal(W.receivedProgress(w, { thread: "t1", text }), undefined, text);
  assert.equal(W.receivedNote(w, { thread: "t1", from: "news-running" }).waits.length, 0, "the real answer settles it");
  assert.equal(W.receivedProgress({ waits: [], notices: [] }, { thread: "t1", text: "Taking both." }), undefined, "no wait, nothing to keep");
});

// brook 11-06 (regression): 4u replied "Approved, go now. Report sha…" on old threads to pix, dashkit and
// news-infra, and after a reload showed no "Waiting on" row. A reply that asks for work back waits; the row survives reload.
test("chat plugin: a reply that asks for a report back shows 'Waiting on X', and the row is back after a reload", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-askback-"));
  process.env.PIX_CHAT_DIR = root; t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "dashkit", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {}, status = new Map();
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  await tools.chat.execute("1", { action: "send", to: "dashkit", thread: "fd816ed0", message: "Approved, go now. Report sha, tests and the :3320/pin check when done." }, undefined, undefined, ctx);
  assert.match(status.get("pix-chat-waits") ?? "", /^dashkit\b/);
  await tools.chat.execute("2", { action: "send", to: "dashkit", thread: "fd816ed0", message: "Thanks, looks good." }, undefined, undefined, ctx);
  status.clear();  // a reload clears every extension status
  for (const f of handlers.session_start) f({}, ctx);
  assert.match(status.get("pix-chat-waits") ?? "", /^dashkit\b/, "the row is back after reload");
  for (const s of ["Start them now, same rules.", "Go ahead and report back.", "做完回我"]) assert.ok(W.asksBack(s), s);
  for (const s of ["Thanks, looks good.", "Step 1 noted, thanks.", "Here is the report from pix."]) assert.ok(!W.asksBack(s), s);
});

// brook 11-09: "no 'Waiting on pix' row... the ui should be stable". Work handed off (a new thread) shows a wait row
// until the reply comes, whatever the sender's wait flag; only an FYI (no work) does not.
test("brook 11-09: handed-off work always shows 'Waiting on X' until the reply, even with wait=false; an FYI does not", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-handoff-"));
  process.env.PIX_CHAT_DIR = root;
  t.after(() => { delete process.env.PIX_CHAT_DIR; });
  const peer = chat.join_({ name: "pix", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "", claims: [] }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {}, status = new Map();
  registerChat({ events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage() {}, getSessionName: () => "4u" });
  const ctx = { cwd: "/4u", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const waits = () => W.loadWaiting(W.waitingPath(root, "4u")).waits;
  await tools.chat.execute("1", { action: "send", to: "pix", message: "Fix the /talk bubble and deploy.", wait: false }, undefined, undefined, ctx);
  assert.deepEqual(waits().map(w => w.to), ["pix"], "wait=false on handed-off work still waits");
  assert.ok([...status.values()].some(v => /pix/.test(String(v))), "a 'Waiting on pix' status shows");
  await tools.chat.execute("2", { action: "send", to: "pix", message: "FYI: brook is on the iPad now.", wait: false }, undefined, undefined, ctx);
  assert.equal(waits().length, 1, "an FYI adds no wait");
});
