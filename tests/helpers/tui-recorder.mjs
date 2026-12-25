// A real Pi TUI run with every listed phi plugin, over a recording terminal replayed in a VirtualScreen
// (tests/core/flow-tui-jitter.test.mjs). A faux model answers prompts; `probe` captures the extension context and API.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InteractiveMode, createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager, SettingsManager } from "../../node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js"; // the build sessions run
import { InMemoryCredentialStore, fauxProvider } from "@earendil-works/pi-ai";
import { VirtualScreen } from "./virtual-screen.mjs";

export const FULL_CLEAR = /\x1b\[2J|\x1b\[3J/;

export async function startRecordedPi({ columns = 120, rows = 40, history = 0, beforeStart, tools = [], env = {}, scratchRoot = tmpdir() } = {}) {
	const home = mkdtempSync(join(scratchRoot, "phi-jitter-"));
	const saved = { ...process.env };
	try { return await startIn(home, saved, { columns, rows, history, beforeStart, tools, env }); }
	// scripts/release-check.mjs retries a failed start: a throw must not leave the scratch HOME in process.env or on disk.
	catch (e) { process.env = saved; rmSync(home, { recursive: true, force: true }); throw e; }
}

async function startIn(home, saved, { columns, rows, history, beforeStart, tools, env }) {
	// A scratch home: no relay key (remote stays off), no Otty, no 4u state, no chat room.
	Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PHI_HOME: join(home, ".phi"), PHI_PROACTIVE_DIR: join(home, "proactive"), PHI_CHAT_OFF: "1", PHI_REMOTE_AUTOSTART: "0", PI_OFFLINE: "1", ...env });
	for (const k of ["TERM_PROGRAM", "TMUX", "SSH_CONNECTION"]) delete process.env[k];
	// 11-09: at night the rest guard answered the test's prompt ("It's rest time"), so the Working loader never came and
	// tui-jitter / background-status failed only between 20:00 and 07:00. The test's clock must not decide it: no evening (11-19: health.evening).
	mkdirSync(join(home, ".phi"), { recursive: true }); writeFileSync(join(home, ".phi", "knobs.json"), JSON.stringify({ "health.evening": "07:00-07:00" }));
	beforeStart?.(home); // scripts/smoke-session.mjs: seed ~/.phi state the plugins read at session start
	const writes = [];
	let onWrite;
	const screen = new VirtualScreen(rows);
	const terminal = { columns, rows, kittyProtocolActive: false, start() {}, stop() {}, drainInput: async () => {}, write: (d) => { writes.push(String(d)); screen.write(d); onWrite?.(String(d)); },
		moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {}, setTitle() {}, setProgress() {}, setProgramStatus() {} };
	const faux = fauxProvider({ provider: "faux", models: [{ id: "m", contextWindow: 200_000 }] });
	const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, quietStartup: true, tuiMode: "regular", defaultProvider: "faux", defaultModel: "m" });
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: join(home, "models.json"), refreshOnCreate: false });
	modelRuntime.registerNativeProvider(faux.provider);
	const root = new URL("../..", import.meta.url).pathname;
	// The base's extensions plus those of each package in PHI_PACKAGES (the release check names the candidate's packages).
	const listed = [root, ...(process.env.PHI_PACKAGES ?? "").split(":").filter(Boolean)].flatMap(r => (JSON.parse(readFileSync(join(r, "package.json"), "utf8")).pi?.extensions ?? []).map((p) => resolve(r, p)));
	const probe = {};
	const capture = (pi) => { probe.pi = pi; pi.on("session_start", (_e, ctx) => { probe.ctx = ctx; }); };
	const createRuntime = async ({ cwd, sessionManager, sessionStartEvent }) => {
		const services = await createAgentSessionServices({ cwd, agentDir: join(home, "agent"), settingsManager, modelRuntime, resourceLoaderOptions: {
			noExtensions: true, additionalExtensionPaths: listed, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, extensionFactories: [capture] } });
		return { ...(await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model: faux.getModel(), ...(tools ? { tools } : {}) })), services, diagnostics: services.diagnostics };
	};
	const sessionManager = SessionManager.inMemory(home);
	// History taller than the screen: the transcript scrolls, so a row added above the editor moves everything up.
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
	for (let i = 0; i < history; i++) {
		sessionManager.appendMessage({ role: "user", content: `question ${i}`, timestamp: i });
		sessionManager.appendMessage({ role: "assistant", content: [{ type: "text", text: `answer ${i}` }], provider: "faux", model: "m", api: faux.api, usage, stopReason: "stop", timestamp: i });
	}
	const runtime = await createAgentSessionRuntime(createRuntime, { cwd: home, agentDir: join(home, "agent"), sessionManager });
	const mode = new InteractiveMode(runtime, { terminal });
	await mode.init();
	const stop = async () => { try { mode.stop(); } catch {} await runtime.dispose().catch(() => {}); process.env = saved; };
	return { setOnWrite: (f) => { onWrite = f; }, mode, runtime, faux, probe, writes, screen, terminal, home, stop };
}

/** Wait until `cond()` holds, polling on real time; fails after `ms`. */
export async function until(cond, ms = 10_000, what = "condition") {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 10));
	}
}
