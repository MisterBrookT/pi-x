// @area ui-mac @speed commit
// brook 2026-12-22 (task standalone-ui): "decouple UI plugins from Phi for Pi standalone. Use Pi native behavior and
// optional lazy host via shared/host-services.ts; no dropped features." Terminal support loads in plain Pi and reports
// working / blocked / idle to Otty from Pi's own events, and says waits and helpers from pi-x's own parts.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { formatProgramStatus } from "@earendil-works/pi-tui";
import { ownProgramStatus } from "../../plugins/terminal-support/program-status.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const sdk = process.env.PI_TEST_SDK ?? "@earendil-works/pi-coding-agent";

test("Pi loads terminal-support without the Phi app", async t => {
	const { DefaultResourceLoader, SettingsManager } = await import(sdk);
	const agentDir = await mkdtemp(join(tmpdir(), "pi-term-"));
	t.after(() => rm(agentDir, { recursive: true, force: true }));
	const loader = new DefaultResourceLoader({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		additionalExtensionPaths: [join(root, "plugins/terminal-support/index.ts")] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
});

const osc = (state, extra = "") => `\x1b]7501;state=${state}:app=pi${extra}\x1b\\`;
const msg = t => `:msg=${Buffer.from(t).toString("base64")}`;

test("without a host the tab status comes from Pi's own busy and question state", () => {
	const out = [];
	const own = ownProgramStatus({ setProgramStatus: s => out.push(formatProgramStatus(s)) });
	own.report({ busy: false });
	assert.equal(out.at(-1), osc("idle"));
	own.report({ busy: true });
	assert.equal(out.at(-1), osc("working", msg("Thinking...")));
	own.report({ busy: true, question: "q1" });
	assert.equal(out.at(-1), "\x1b]7501;state=blocked:app=pi:kind=question\x1b\\");
	own.report({ busy: false });
	assert.equal(out.at(-1), osc("idle"));
});

test("the extension reports Pi events to Otty, and a wait, helpers and jobs from the other pi-x plugins", async () => {
	const saved = { TERM_PROGRAM: process.env.TERM_PROGRAM, TERM: process.env.TERM, TMUX: process.env.TMUX, SSH_CONNECTION: process.env.SSH_CONNECTION };
	Object.assign(process.env, { TERM_PROGRAM: "otty", TERM: "xterm-256color" }); delete process.env.TMUX; delete process.env.SSH_CONNECTION;
	try {
		const { default: terminalSupport } = await import("../../plugins/terminal-support/index.ts");
		const out = [], handlers = {}, listeners = {};
		let widget;
		const events = { on: (n, f) => { (listeners[n] ??= []).push(f); return () => {}; }, emit: (n, d) => (listeners[n] ?? []).forEach(f => f(d)) };
		terminalSupport({ events, on: (n, f) => { handlers[n] = f; } });
		const terminal = { setProgramStatus: s => out.push(formatProgramStatus(s)), write() {} };
		handlers.session_start({}, { mode: "tui", ui: { setWidget: (_k, f) => { widget = f; } } });
		widget({ terminal });
		assert.equal(out.at(-1), osc("idle"));
		handlers.agent_start();
		assert.equal(out.at(-1), osc("working", msg("Thinking...")));
		events.emit("phi:question:open", { id: "q" });
		assert.equal(out.at(-1), "\x1b]7501;state=blocked:app=pi:kind=question\x1b\\");
		events.emit("phi:question:close", { id: "q" });
		handlers.agent_settled();
		assert.equal(out.at(-1), osc("idle"));
		const parts = await import("../../plugins/shared/screen-parts.ts"), pi = { events };
		parts.setPart(pi, "status", { text: "Waiting on phi", kind: "wait", spin: true });
		handlers.agent_start();
		assert.equal(out.at(-1), osc("working", msg("Waiting on phi")));
		parts.setPart(pi, "status", undefined);
		parts.setPart(pi, "subagents", [{ agent: "worker", task: "x", running: true }, { agent: "worker", task: "y", running: false }]);
		handlers.agent_settled();
		assert.equal(out.at(-1), osc("working", msg("1 worker running")));
		parts.setPart(pi, "subagents", undefined);
		listeners["phi:background-state:query"] = [state => { state.running = 2; }];
		handlers.agent_settled();
		assert.equal(out.at(-1), osc("working", msg("2 jobs running")));
		handlers.session_shutdown({ reason: "reload" });
	} finally { for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v); }
});
