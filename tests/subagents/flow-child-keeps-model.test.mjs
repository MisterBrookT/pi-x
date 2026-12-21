// @area job/subagents @speed commit
// brook 12-20 (subagent-friction 1): "model_verification_failed after the work was done: a scout launched as
// phi-anthropic/claude-sonnet-5-5:low (from ~/.phi/models.yaml) reported claude-opus-5-5 ... Fix the real cause so the
// child runs the requested model."
// The cause: inside a subagent child, the agents extension saw a brand-new session with no role and applied models.yaml
// `plain` (Opus, thinking from settings) half a second after pi-subagents set the requested model. A child keeps the
// model pi-subagents gave it; a normal new plain session still takes models.yaml plain.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import registerAgents from "../../plugins/agents/index.ts";
import modelRoles from "../../plugins/model-roles/index.ts";
import agentsConfig from "../agents/fixtures/roles.mjs";
import { setRole } from "../../plugins/shared/role-models.ts";
import { stopSingle } from "../../plugins/core/single-timer.ts";
import { tempKnobsHome } from "../helpers/knobs-file.mjs";

const MODELS = [{ provider: "phi-anthropic", id: "claude-opus-5-5" }, { provider: "phi-anthropic", id: "claude-sonnet-5-5" }];

function session() {
	const handlers = new Map(), entries = [], changes = [];
	// pi-subagents launched the child on sonnet:low (its first model_change and thinking entries).
	const s = { model: MODELS[1], thinking: "low" };
	const on = (n, h) => { const list = handlers.get(n) ?? []; list.push(h); handlers.set(n, list); };
	const pi = {
		on, registerCommand: () => {}, registerTool: () => {}, getActiveTools: () => [], setActiveTools: () => {},
		events: { on: () => {}, emit: () => {} },
		setModel: async (m) => { changes.push(`${m.provider}/${m.id}`); s.model = m; s.thinking = "medium"; return true; },
		setThinkingLevel: (l) => { s.thinking = l; },
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		getSessionName: () => "scout", getSettings: () => ({}),
	};
	registerAgents(pi, async () => agentsConfig, { hub: async () => { throw new Error("no hub"); }, on: () => false, deskTickMs: 3_600_000 });
	const roles = modelRoles(pi, { tickMs: 3_600_000 });
	stopSingle("model-roles-apply"); stopSingle("agents-desk");
	const ctx = {
		mode: "tui", cwd: "/", get model() { return s.model; }, isIdle: () => true,
		modelRegistry: { getAll: () => MODELS, getAvailable: () => MODELS, find: (p, id) => MODELS.find(m => m.provider === p && m.id === id) },
		sessionManager: { getEntries: () => entries, getLeafId: () => entries.length, getSessionId: () => "", getSessionFile: () => undefined, getBranch: () => entries },
		ui: { notify: () => {} },
	};
	const start = async () => { for (const h of handlers.get("session_start") ?? []) await h({}, ctx); };
	return { s, changes, start, check: () => roles.applier.check(ctx) };
}

const withChild = async (on, f) => {
	const old = process.env.PI_SUBAGENT_CHILD, agent = process.env.PHI_AGENT;
	delete process.env.PHI_AGENT;
	if (on) process.env.PI_SUBAGENT_CHILD = "1"; else delete process.env.PI_SUBAGENT_CHILD;
	try { return await f(); } finally { if (old === undefined) delete process.env.PI_SUBAGENT_CHILD; else process.env.PI_SUBAGENT_CHILD = old; if (agent !== undefined) process.env.PHI_AGENT = agent; }
};

test("brook 12-20: a subagent child keeps the model pi-subagents set; a new plain session still takes models.yaml plain", async () => {
	writeFileSync(join(tempKnobsHome(), "models.yaml"), "plain:\n  - phi-anthropic/claude-opus-5-5\nscout:\n  - phi-anthropic/claude-sonnet-5-5:low\n");
	const child = session();
	await withChild(true, async () => {
		await child.start();
		setRole("plain", [{ provider: "phi-anthropic", id: "claude-opus-5-5" }]); // a roles save while the child runs
		await child.check();
	});
	assert.deepEqual(child.changes, [], "no model_change after the child started");
	assert.equal(`${child.s.model.provider}/${child.s.model.id}:${child.s.thinking}`, "phi-anthropic/claude-sonnet-5-5:low");

	const plain = session();
	await withChild(false, () => plain.start());
	assert.equal(plain.s.model.id, "claude-opus-5-5", "a brand-new plain session takes models.yaml plain");
});
