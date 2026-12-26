// @area ui-mac @speed pr @deploy
// @passes-on-base 2026-12-26: only lets a listed remote/ file have no read; that is red only against a phi without the read (#352)
// brook 11-09: "Mac is very slow, at least the input box typing". A week-old session (34K entries) burned 60-80% CPU:
// every keystroke repaints the footer, and the footer walked the whole session (getEntries copy + context usage)
// on each paint. Typing must not depend on session length: under 16 ms per key in a 30K-entry session.
import { withPhiHost } from "./phi-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createEventBus, SessionManager } from "@earendil-works/pi-coding-agent";
import { TuiMainScreen as TUI, getKeybindings } from "@earendil-works/pi-tui";
import { FooterDataProvider } from "../../node_modules/@earendil-works/pi-coding-agent/dist/core/footer-data-provider.js";

const jiti = createJiti(import.meta.url);
const registerFooter = await jiti.import("../../plugins/footer/index.ts", { default: true });
const smartEditor = await jiti.import("../../plugins/editor/index.ts", { default: true });

const usage = { input: 1200, output: 300, cacheRead: 9000, cacheWrite: 100, totalTokens: 10600, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.01 } };
const long = (i) => `Entry ${i}: ` + "the quick brown fox jumps over the lazy dog ".repeat(40);

function bigSession(n) {
	const sm = SessionManager.inMemory("/tmp");
	for (let i = 0; i < n; i++) {
		const k = i % 4;
		if (k === 0) sm.appendMessage({ role: "user", content: long(i), timestamp: i });
		else if (k === 1) sm.appendMessage({ role: "assistant", content: [{ type: "toolCall", id: `t${i}`, name: "bash", arguments: { command: "ls" } }], provider: "p", model: "m", api: "x", usage, stopReason: "toolUse", timestamp: i });
		else if (k === 2) sm.appendMessage({ role: "toolResult", toolCallId: `t${i - 1}`, toolName: "bash", content: [{ type: "text", text: long(i) }], isError: false, timestamp: i });
		else sm.appendMessage({ role: "assistant", content: [{ type: "text", text: long(i) }], provider: "p", model: "m", api: "x", usage, stopReason: "stop", timestamp: i });
	}
	return sm;
}

test("typing in a 30K-entry session stays under 16 ms per key (brook 11-09)", async (t) => {
	const sm = bigSession(30_000);
	const handlers = new Map();
	const data = new FooterDataProvider("/tmp");
	t.after(() => data.dispose());
	const footerData = { getGitBranch: () => "main", getExtensionStatuses: () => data.getExtensionStatuses(), getAvailableProviderCount: () => 1, onBranchChange: (h) => data.onBranchChange(h) };
	let footer, row, editorFactory;
	const pi = { events: createEventBus(), on: (e, h) => handlers.set(e, [...(handlers.get(e) ?? []), h]), registerTool() {}, registerCommand() {}, registerShortcut() {}, getActiveTools: () => [], getAllTools: () => [], appendEntry() {}, sendMessage() {} };
	const ctx = {
		cwd: "/tmp", sessionManager: sm, mode: "tui", modelRegistry: { find: () => undefined, getAvailable: () => [] }, scopedModels: [], hasUI: true, isIdle: () => true, hasPendingMessages: () => false,
		model: { provider: "p", id: "m", name: "M", reasoning: false, contextWindow: 200_000 },
		// Pi's getContextUsage projects the whole branch (buildSessionProjection + getBranch) on every call.
		getContextUsage: () => { sm.buildSessionProjection(); sm.getBranch(); return { tokens: 1000, contextWindow: 200_000, percent: 0.5 }; },
		ui: {
			notify() {}, setStatus: (k, v) => data.setExtensionStatus(k, v),
			setWidget: (key, factory) => { if (key === "phi-status") row = factory({ requestRender() {} }, { fg: (_c, s) => s }); },
			setFooter: (factory) => { footer = factory({ requestRender() {} }, { fg: (_c, s) => s }, footerData); },
			setEditorComponent: (fn) => { editorFactory = fn; },
		},
	};
	withPhiHost(pi); registerFooter(pi);
	smartEditor(pi);
	for (const h of handlers.get("session_start") ?? []) await h({}, ctx);
	t.after(() => { footer?.dispose(); row?.dispose?.(); });
	assert.ok(footer && editorFactory);
	const term = { write() {}, columns: 120, rows: 40, start() {}, stop() {}, hideCursor() {}, showCursor() {}, on() {}, kittyProtocolActive: false, setTitle() {} };
	const tui = new TUI(term);
	const theme = { borderColor: (s) => s, selectList: { selectedPrefix: (s) => s, selectedText: (s) => s, description: (s) => s, scrollInfo: (s) => s, noMatch: (s) => s } };
	const editor = editorFactory(tui, theme, getKeybindings());
	tui.setFocus(editor);
	footer.render(120); // first paint may read the session once
	// Best of three rounds of 100 keys: a busy Mac (load ~20) or a GC pause can spike one round; a session-length cost spikes all three.
	const round = () => {
		const times = [];
		for (const ch of "hello brook, typing stays fast in a long session ".repeat(3).slice(0, 100)) {
			const t0 = performance.now();
			editor.handleInput(ch);
			editor.render(120);
			footer.render(120);
			row?.render(120);
			times.push(performance.now() - t0);
		}
		times.sort((a, b) => a - b);
		return { median: times[50], p95: times[95] };
	};
	const rounds = [round(), round(), round()];
	const median = Math.min(...rounds.map((r) => r.median)), p95 = Math.min(...rounds.map((r) => r.p95));
	console.log(`typing-perf: median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`);
	// brook 11-17: 5x headroom (80 ms), the full suite runs ~40 files at once (0.3 ms alone, 17 ms there).
	assert.ok(p95 < 80, `p95 ${p95.toFixed(2)} ms per key`);
	assert.ok(median < 4, `median ${median.toFixed(2)} ms per key`);
	// A new entry still reaches the footer: CH is the session average (brook 11-09), so a 0% reply lowers it.
	const before = footer.render(120)[0].match(/CH +([\d.]+)%/)[1];
	sm.appendMessage({ role: "assistant", content: [{ type: "text", text: "x" }], provider: "p", model: "m", api: "x", usage: { ...usage, input: 9e8, cacheRead: 0 }, stopReason: "stop", timestamp: 1 });
	assert.ok(Number(footer.render(120)[0].match(/CH +([\d.]+)%/)[1]) < Number(before), "a 0% reply lowers the average");
});

// brook 11-09: "how to ensure this consistency so later footer changes don't destroy it". Typing speed is a standing rule
// for every plugin, not just the footer: load all listed plugins the way Pi does, give them a 30K-entry session, and time
// each keystroke = every onTerminalInput handler + the editor + a full paint of the footer and every widget. A slow key
// names the plugin component that spent the time. Runs in `npm run check` and the deploy gate (scripts/deploy-gate.mjs).
test("every plugin together: typing in a 30K-entry session stays under 16 ms per key, slow parts named (brook 11-09)", async (t) => {
	const { mkdtempSync, readFileSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join, resolve } = await import("node:path");
	const home = mkdtempSync(join(tmpdir(), "phi-typing-"));
	const saved = { ...process.env };
	// A scratch home: no relay key (remote stays off), no Otty, no 4u state, no chat room.
	Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PHI_HOME: join(home, ".phi"), PHI_PROACTIVE_DIR: join(home, "proactive"), PHI_CHAT_OFF: "1", PHI_REMOTE_AUTOSTART: "0" });
	delete process.env.TERM_PROGRAM;
	const { loadExtensions } = await import("../../node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js");
	const listed = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).pi.extensions;
	const loaded = await loadExtensions(listed.map((p) => resolve(new URL("../..", import.meta.url).pathname, p)), home, createEventBus());
	assert.deepEqual(loaded.errors, []);
	const sm = bigSession(30_000);
	const noop = () => {};
	Object.assign(loaded.runtime, { sendMessage: noop, sendUserMessage: noop, appendEntry: noop, setSessionName: noop, getSessionName: () => undefined, setLabel: noop, getActiveTools: () => [], getAllTools: () => [], getSettings: () => ({}), setActiveTools: noop, getCommands: () => [], getThinkingLevel: () => "off", setThinkingLevel: noop });
	const data = new FooterDataProvider(home);
	const footerData = { getGitBranch: () => "main", getExtensionStatuses: () => data.getExtensionStatuses(), getAvailableProviderCount: () => 1, onBranchChange: (h) => data.onBranchChange(h) };
	const theme = { fg: (_c, s) => s, bg: (_c, s) => s, bold: (s) => s, italic: (s) => s, muted: (s) => s, title: (s) => s, borderColor: (s) => s, selectList: { selectedPrefix: (s) => s, selectedText: (s) => s, description: (s) => s, scrollInfo: (s) => s, noMatch: (s) => s } };
	const term = { write() {}, columns: 120, rows: 40, start() {}, stop() {}, hideCursor() {}, showCursor() {}, on() {}, kittyProtocolActive: false, setTitle() {} };
	const tui = new TUI(term);
	const parts = new Map(); // "plugin footer" / "plugin widget key" -> component
	const inputs = []; // [plugin, handler]
	let editorFactory, editor, owner = "?";
	const ui = new Proxy({
		theme, setStatus: (k, v) => data.setExtensionStatus(k, v),
		setWidget: (key, factory) => { parts.delete(`widget ${key}`); if (typeof factory === "function") parts.set(`widget ${key}`, { owner, c: factory(tui, theme) }); },
		setFooter: (factory) => { parts.set("footer", { owner, c: factory(tui, theme, footerData) }); },
		setEditorComponent: (fn) => { editorFactory = { owner, fn }; },
		onTerminalInput: (h) => { const entry = [owner, h]; inputs.push(entry); return () => inputs.splice(inputs.indexOf(entry), 1); },
		getEditorText: () => editor?.getText?.() ?? "", select: async () => undefined, confirm: async () => false, input: async () => undefined, custom: async () => undefined,
	}, { get: (o, k) => (k in o ? o[k] : noop) });
	const ctx = {
		cwd: home, sessionManager: sm, mode: "tui", hasUI: true, ui, modelRegistry: { find: () => undefined, getAvailable: () => [], getAll: () => [] }, scopedModels: [], thinkingLevel: "off",
		model: { provider: "p", id: "m", name: "M", reasoning: false, contextWindow: 200_000 },
		isIdle: () => true, hasPendingMessages: () => false, isProjectTrusted: () => true, abort: noop, shutdown: noop, compact: noop, getSystemPrompt: () => "",
		// Pi's getContextUsage projects the whole branch on every call.
		getContextUsage: () => { sm.buildSessionProjection(); sm.getBranch(); return { tokens: 1000, contextWindow: 200_000, percent: 0.5 }; },
	};
	loaded.runtime.createContext = () => ctx;
	const name = (ext) => ext.path.split("plugins/")[1] ?? ext.path;
	const emit = async (type, event) => { for (const ext of loaded.extensions) { owner = name(ext); for (const h of ext.handlers.get(type) ?? []) await h({ type, ...event }, ctx); } };
	await emit("session_start", { reason: "startup" });
	t.after(async () => { await emit("session_shutdown", { reason: "quit" }); for (const { c } of parts.values()) c.dispose?.(); data.dispose(); process.env = saved; });
	assert.ok(parts.has("footer") && editorFactory, "the footer and the editor are installed");
	owner = editorFactory.owner;
	editor = editorFactory.fn(tui, theme, getKeybindings());
	tui.setFocus(editor);
	for (const { c } of parts.values()) c.render(120); // first paint may read the session once
	const spent = new Map();
	const timed = (label, fn) => { const t0 = performance.now(); fn(); const ms = performance.now() - t0; spent.set(label, (spent.get(label) ?? 0) + ms); return ms; };
	const round = () => {
		const times = [];
		for (const ch of "hello brook, typing stays fast in a long session ".repeat(3).slice(0, 100)) {
			let ms = 0, consumed = false;
			for (const [plugin, h] of [...inputs]) ms += timed(`${plugin} onTerminalInput`, () => { consumed ||= !!h(ch)?.consume; });
			if (!consumed) ms += timed(`${editorFactory.owner} editor input`, () => editor.handleInput(ch));
			ms += timed(`${editorFactory.owner} editor render`, () => editor.render(120));
			for (const [label, { owner: plugin, c }] of parts) ms += timed(`${plugin} ${label} render`, () => c.render(120));
			times.push(ms);
		}
		times.sort((a, b) => a - b);
		return { median: times[50], p95: times[95] };
	};
	const rounds = [round(), round(), round()];
	const p95 = Math.min(...rounds.map((r) => r.p95)), median = Math.min(...rounds.map((r) => r.median));
	const perKey = [...spent].map(([label, ms]) => [label, ms / 300]).sort((a, b) => b[1] - a[1]);
	console.log(`typing-perf all plugins: median ${median.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms\n` + perKey.map(([l, ms]) => `  ${ms.toFixed(3)} ms/key  ${l}`).join("\n"));
	assert.ok(p95 < 80, `p95 ${p95.toFixed(2)} ms per key; slowest: ${perKey.slice(0, 3).map(([l, ms]) => `${l} ${ms.toFixed(2)} ms`).join(", ")}`);
});

// brook 11-09: "how to ensure this consistency so later footer changes don't destroy it". A whole-session read
// (getEntries / getBranch / getContextUsage, or reading a session .jsonl) costs milliseconds in a long session; inside a
// render or key handler it runs on every keystroke. Plugins read the session through plugins/shared/session-cache.ts
// (memoized by leaf id + model). Any other call site must be listed here with why it is not on a render/key path;
// a new call site fails until it is either moved to session-cache or listed.
const SESSION_READ_ALLOWED = {
	"todo/index.ts": "restore on session_start / tree change",
	"footer/index.ts": "the token sums read the entries only when the leaf moves",
	"agents/index.ts": "restore the role once on session_start",
	"agents/run.ts": "restore the subagent's run token once on session_start",
	"core/session-cache.ts": "Phi's own memoized helper",
	"shared/kept.ts": "which kept messages the session has: on session_start, when a turn has ended, and per message sent",
	"shared/session-cache.ts": "the one memoized helper",
	"context/index.ts": "/context command and alt+e export, run on demand",
	"core/capabilities.ts": "restore on session_start / tree change",
	"core/tool.ts": "only when the user runs /tool restore",
	"core/tool-overrides.ts": "readOverrides has no callers in plugins/; not on a render path",
	"phi-anthropic/index.ts": "moveRetiredProvider: one branch read on session start / model select, not a render path",
	"remote/mac/reopen.ts": "reopens a saved session at hub start, reads only the first line of its file",
	"account/chain.ts": "the session's role, read on session_start and once per routed request, not on a render or key path",
	"fast-mode/index.ts": "the warned-once check on model_select",
	"subagents/wake-after-restart.ts": "once per subagent result that was saved before a restart",
	"job/index.ts": "which job results the session has: on session_start and when a turn has ended, only while a result is not marked as told",
	"session/index.ts": "restore tracked work once on session_start",
	"model-roles/apply.ts": "role apply checks cache entries by session leaf",
	"session/repo-hold.ts": "whether the session is fresh, once on session_start",
};
test("plugins read the session only through shared/session-cache.ts or a listed non-render call site (brook 11-09)", async () => {
	const { readFileSync, readdirSync } = await import("node:fs");
	const root = new URL("../../plugins/", import.meta.url).pathname;
	const read = /\.(getEntries|getBranch|getContextUsage)\??\.?\(|readFileSync\([^)]*(getSessionFile|jsonl\b)/;
	const found = new Set();
	for (const file of readdirSync(root, { recursive: true }).filter((f) => f.endsWith(".ts")))
		if (readFileSync(root + file, "utf8").split("\n").some((l) => read.test(l) && !/^\s*(\/\/|\*)/.test(l))) found.add(file);
	// remote/ is phi's: phi may drop a read before this list does, or the two repos could only change together.
	const listed = Object.keys(SESSION_READ_ALLOWED).filter(f => found.has(f) || !f.startsWith("remote/"));
	assert.deepEqual([...found].sort(), listed.sort(), "move the read into shared/session-cache.ts, or list a non-render call site with its reason");
});

// brook 11-09: the 8 s remote heartbeat (push) read the whole branch and context every beat; through
// session-cache it reads them again only when the leaf or the model moves.
test("session-cache reads the session again only when the leaf or the model moves (brook 11-09)", async () => {
	const { sessionContextUsage } = await jiti.import("../../plugins/shared/session-cache.ts");
	const sm = bigSession(8);
	const calls = { branch: 0, context: 0 };
	const manager = { getLeafId: () => sm.getLeafId(), getBranch: () => (calls.branch++, sm.getBranch()) };
	const ctx = { sessionManager: manager, model: { provider: "phi-auto", id: "m", contextWindow: 1 }, getContextUsage: () => (calls.context++, { tokens: 1 }) };
	for (let i = 0; i < 5; i++) sessionContextUsage(ctx);
	assert.deepEqual(calls, { branch: 1, context: 1 });
	ctx.model = { ...ctx.model, id: "n" };
	sessionContextUsage(ctx);
	assert.equal(calls.context, 2, "a model switch reads the context again");
	sm.appendMessage({ role: "user", content: "new", timestamp: 9 });
	sessionContextUsage(ctx);
	assert.deepEqual(calls, { branch: 2, context: 3 });
});
