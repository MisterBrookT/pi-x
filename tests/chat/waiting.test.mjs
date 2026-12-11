// @area chat @speed pr
// @passes-on-base brook 12-03 strip wording update (waits drop the quoted message, Mac row = phone strip); the failing-first check is tests/core/flow-mac-phone-strip.test.mjs
import assert from "node:assert/strict";
import { sessionHub } from "../helpers/session-hub.mjs";
import test from "node:test";
import { mkdtempSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { flat } from "../helpers/session-read.mjs";
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "chat-knobs-")); // defaults, never brook's ~/.phi/knobs.json
const jiti = createJiti(import.meta.url);
const C = await jiti.import("../../plugins/shared/check-clock.ts");
const W = await jiti.import("../../plugins/chat/waiting.ts");
const chat = await jiti.import("../../plugins/chat/chat.ts");
const registerChat = await jiti.import("../../plugins/chat/index.ts", { default: true });

const empty = { waits: [], notices: [] };
const H = 3600_000;

// Rule (brook, AGENTS.md before 11-09): wait=true marks that the sender expects an answer; the status row shows who it waits for.
test("waiting: a running peer that exits shows 'X left' briefly, then clears", () => {
  let w = W.sentNote(empty, { to: "phi", at: 0 }, true);
  w = W.tick(w, new Set(["phi"]), 60_000);
  assert.equal(W.waitingText(w), "Waiting for phi");
  w = W.tick(w, new Set(), 120_000);
  assert.equal(W.waitingText(w), "Waiting for phi", "a short absence (a Phi reload) is not leaving");
  w = W.tick(w, new Set(), 120_000 + W.GONE_GRACE_MS);
  assert.equal(W.waitingText(w), "phi left");
  assert.equal(W.waitingText(W.tick(w, new Set(), 120_000 + W.GONE_GRACE_MS + W.NOTICE_MS)), undefined);
});

test("brook 11-09 'make our whole mechanism more simple': a wait has no time limit; it ends on a reply, close, or the receiver leaving", () => {
  let w = W.sentNote(empty, { to: "phi", at: 0 }, false);
  w = W.tick(w, new Set(), 30 * 24 * H);
  assert.equal(W.waitingText(w), "Waiting for phi", "still waiting after a month (wait.noReplyMin and giveUpMin are gone)");
  assert.equal(W.waitingText(W.receivedNote(w, { from: "phi" })), undefined);
});

test("chat plugin: sending an ask shows 'Waiting for phi', survives reload, clears on the reply", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-wait-"));
  process.env.PHI_CHAT_DIR = root;
  t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const peer = chat.join_({ name: "phi", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "" }, () => {}, root);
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
  await s.tools.chat.execute("1", { action: "send", to: "phi", message: "status?" }, undefined, undefined, s.ctx);
  assert.match(s.status.get("phi-chat-waits"), /^phi$/);
  assert.equal(s.status.get("phi-chat"), undefined, "not squeezed beside remote/memory");
  const file = W.waitingPath(root, "for-you");
  assert.ok(existsSync(file));
  // /reload: a fresh plugin instance reads the file back.
  s.stop(); s = start(); t.after(() => s.stop());
  assert.match(s.status.get("phi-chat-waits"), /^phi\b/);
  chat.send("phi", "for-you", "all good", root);
  // 11-09 check-8: fs.watch can miss the event under load; the 5 s drain poll (chat.ts) is the promise, so wait 6 s, not 2.
  for (let i = 0; i < 300 && s.status.has("phi-chat-waits"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.status.get("phi-chat-waits"), undefined);
});

test("phone: a session waiting on another shows the same quiet 'Waiting for phi' in the list and the chat", async (t) => {
  const { chromium, devices } = await import("playwright");
  const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
  const token = "chat-wait-token-1234567890";
  const home = mkdtempSync(join(tmpdir(), "chat-wait-hub-"));
  const hub = await startRemoteHub({ token, port: 0, home });
  t.after(() => hub.close());
  const base = `http://127.0.0.1:${hub.port}`;
  await fetch(`${base}/agent/s1`, { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "4u", named: true, cwd: "/y", busy: false, peerWait: "Waiting for phi", /* 11-10 core step 4e: the live line reads the screen rows only */ screen: [{ kind: "status", status: { text: "Waiting for phi", kind: "wait", spin: true } }], messages: [{ role: "user", text: "hi" }] }) });
  const list = await (await fetch(`${base}/api/sessions`, { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.find((s) => s.id === "s1").peerWait, "Waiting for phi");
  const browser = await chromium.launch({ headless: true, ...(process.env.PHI_TEST_BROWSER_PATH ? { executablePath: process.env.PHI_TEST_BROWSER_PATH } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage({ ...devices["iPhone 13"] });
  await page.addInitScript(() => { localStorage.phiRemoteSession = "s1"; });
  await page.goto(`${base}/#token=${token}`);
  // brook 12-03: the wait rides the one strip under the messages; the spinner keeps only Pi's working text.
  await page.waitForFunction(() => /waiting for phi/i.test(document.getElementById("wsStrip")?.textContent || ""));
  assert.doesNotMatch(await page.locator("#thinking").textContent(), /Waiting/);
  assert.equal(await page.locator("#phoneWaits .sr-t").textContent(), "");
  assert.equal(await page.locator(".peer-wait-line").count(), 0);
  if (process.env.PHI_SHOT) await page.screenshot({ path: process.env.PHI_SHOT });
  await page.evaluate(() => setDrawer(true)); // brook 11-17: no top bar; the drawer opens by swipe or ⌘⇧L
  // brook 11-09 later ("not text, just simple symbols"): the list row shows the spinner symbol for the wait.
  assert.equal(await page.locator('#sessions .row[data-id="s1"] .state.working').count(), 1);
});

test("real Pi session: an ask sent with the chat tool reaches the phone as peerWait; the reply clears it", async (t) => {
  const { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const { InMemoryCredentialStore } = await import("@earendil-works/pi-ai");
  const { readFile } = await import("node:fs/promises");
  const { startRemoteHub } = await import("../../plugins/remote/hub/remote-hub.ts");
  const registerRemote = (await import("../../plugins/remote/index.ts")).default;
  const dir = mkdtempSync(join(tmpdir(), "chat-wait-rt-")), root = join(dir, "chat");
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const peer = chat.join_({ name: "phi", cwd: "/x", pid: process.pid, at: 0, status: "idle", doing: "" }, () => {}, root);
  t.after(() => peer.close());
  const tokenPath = join(dir, "token");
  const probe = await sessionHub(t, tokenPath), port = probe.port;
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false });
  await modelRuntime.setRuntimeApiKey("anthropic", "test-only");
  const model = modelRuntime.getModels("anthropic")[0];
  const sessionManager = SessionManager.inMemory(dir);
  const createRuntime = async ({ cwd, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir: dir, settingsManager, modelRuntime, resourceLoaderOptions: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => registerRemote(pi, { port, tokenPath, transports: [] }), pi => registerChat(pi)] } });
    return { ...(await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, tools: [] })), services, diagnostics: services.diagnostics };
  };
  const runtime = await createAgentSessionRuntime(createRuntime, { cwd: dir, agentDir: dir, sessionManager });
  await runtime.session.bindExtensions({ mode: "rpc", commandContextActions: { waitForIdle: () => runtime.session.waitForIdle(), newSession: async () => ({ cancelled: true }), fork: async () => ({ cancelled: true }), navigateTree: async () => ({ cancelled: true }), switchSession: async () => ({ cancelled: true }), reload: async () => {} } });
  t.after(async () => { await runtime.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); await runtime.dispose(); });
  await runtime.session.prompt("/rc");
  const headers = { authorization: `Bearer ${(await readFile(tokenPath, "utf8")).trim()}` };
  const id = runtime.session.sessionManager.getSessionId();
  const get = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/api/sessions/${id}?after=0&all=1`, { headers })).json().then(flat); } catch { return {}; } };
  const until = async (p, what) => { for (let i = 0; i < 200; i++) { const s = await get(); if (p(s)) return s; await new Promise(r => setTimeout(r, 50)); } assert.fail(what); };
  const tool = runtime.session.extensionRunner.getAllRegisteredTools().find(x => x.definition.name === "chat").definition;
  const me = chat.board(root).find(x => x.name !== "phi").name;
  await tool.execute("1", { action: "send", to: "phi", message: "status?" }, undefined, undefined, { cwd: dir });
  await until(s => s.peerWait === "Waiting for phi", "the phone sees the wait");
  chat.send("phi", me, "done", root);
  await until(s => !s.peerWait, "the reply clears it on the phone");
});

test("chat plugin: a message carries the check schedule; when the receiver leaves without replying, the sender is woken with 'Check on …'", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-check-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const peer = chat.join_({ name: "mango-2", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "" }, () => {}, root);
  const handlers = {}, tools = {}, status = new Map(), sent = [];
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "for-you" };
  registerChat(pi);
  const ctx = { cwd: "/for-you", hasUI: true, ui: { setStatus: (k, v) => v === undefined ? status.delete(k) : status.set(k, v) } };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  const r = await tools.chat.execute("1", { action: "send", to: "mango-2", message: "vLLM batching. Batch it." }, undefined, undefined, ctx);
  assert.match(r.content[0].text, /Next check \d\d:\d\d if no reply/);
  assert.match(status.get("phi-chat-waits"), /^mango-2$/);
  peer.close();
  // The plugin's own tick (every 30 s) notices; trigger it the way a reload would. A short absence is grace (a Phi reload).
  for (const f of handlers.session_start) f({}, ctx);
  assert.ok(!sent.some(x => x.m.customType === "phi-chat-check"), "seconds off the board is not leaving");
  const f0 = W.waitingPath(root, "for-you"), w0 = W.loadWaiting(f0);
  W.saveWaiting(f0, { ...w0, waits: w0.waits.map(x => ({ ...x, goneSince: Date.now() - W.GONE_GRACE_MS - 1 })) });
  for (const f of handlers.session_start) f({}, ctx);
  const wake = sent.find(x => x.m.customType === "phi-chat-check");
  assert.ok(wake, "the sender is woken");
  assert.match(wake.m.content, /^Check on mango-2 \(vLLM batching\): mango-2 left without replying/);
  assert.equal(wake.o.triggerTurn, true);
});

// brook 11-04: four "no reply for 9/14/19/24 min" checks queued during one long turn arrived after the reply
// had already closed the wait.
test("chat plugin: due checks wait while this session works; a reply during the turn means no stale check after it", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "chat-busy-check-"));
  process.env.PHI_CHAT_DIR = root; t.after(() => { delete process.env.PHI_CHAT_DIR; });
  const peer = chat.join_({ name: "phi", cwd: "/x", pid: process.pid, at: 0, status: "busy", doing: "" }, () => {}, root);
  t.after(() => peer.close());
  const handlers = {}, tools = {}, sent = [];
  const pi = { events: { on() {}, emit() {} }, on: (e, f) => { (handlers[e] ??= []).push(f); }, registerTool: (x) => { tools[x.name] = x; }, registerMessageRenderer() {}, sendMessage: (m, o) => sent.push({ m, o }), getSessionName: () => "phi-bell" };
  registerChat(pi);
  const ctx = { cwd: "/bell", hasUI: false };
  for (const f of handlers.session_start) f({}, ctx);
  t.after(() => { for (const f of handlers.session_shutdown) f({}, ctx); });
  await tools.chat.execute("1", { action: "send", to: "phi", message: "may I add a line?" }, undefined, undefined, ctx);
  const me = "phi-bell", file = W.waitingPath(root, me);  // brook 12-06: the board name is the session name
  const due = () => { C.sharedClock(pi).pick(1e-6); };  // brook 11-18: the session's one schedule
  const checks = () => sent.filter(x => x.m.customType === "phi-check").length;  // brook 11-11 (via 4u): "one shared check" for all waits: quiet checks now arrive as one 'phi-check' message from shared/check-clock.ts.
  for (const f of handlers.agent_start) f({}, ctx);
  due();
  for (const f of handlers.session_start) f({}, ctx);  // a tick mid-turn
  assert.equal(checks(), 0, "no check queued while working");
  chat.send("phi", me, "ok, go ahead", root);
  for (let i = 0; i < 350 && W.loadWaiting(file).waits.length; i++) await new Promise(r => setTimeout(r, 20));
  for (const f of handlers.agent_end) f({}, ctx);
  assert.equal(checks(), 0, "the reply closed the wait: nothing stale after the turn");
  // Without a reply, the due check fires right when the turn ends.
  await tools.chat.execute("2", { action: "send", to: "phi", message: "another" }, undefined, undefined, ctx);
  for (const f of handlers.agent_start) f({}, ctx);
  due();
  for (const f of handlers.session_start) f({}, ctx);
  assert.equal(checks(), 0);
  for (const f of handlers.agent_end) f({}, ctx);
  assert.equal(checks(), 1);
});

test("waiting: a Phi reload (receiver off the board for seconds, then back) keeps the wait", () => {
  let w = W.sentNote(empty, { to: "phi", at: 0 }, true);
  w = W.tick(w, new Set(["phi"]), 10_000);
  const gone = W.tick(w, new Set(), 20_000);
  assert.equal(gone.waits.length, 1); assert.deepEqual(gone.wakes, []);
  const back = W.tick(gone, new Set(["phi"]), 40_000);
  assert.equal(back.waits.length, 1); assert.equal(back.waits[0].goneSince, undefined);
});
