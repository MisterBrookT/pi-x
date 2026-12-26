// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// #151, seen 12-21 05:32: 10 idle sessions read `Auto: Sol 6.2` while the route was on Fable; only a real turn fixed one.
// Real Pi runtime on Auto, idle: the route moves (a limit booked on its model) -> the footer's model and the hub's
// query name the new model within one refresh, and no request is sent.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current, AUTO = PROVIDERS.auto.current;
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-idle-label-"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-idle-label-agent-"));
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: home }] }));
writeFileSync(join(home, "auth.json"), "{}");
const FABLE = "claude-fable-5-2", SOL = "gpt-6.2-sol";
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { setRole } = await import("../../plugins/shared/role-models.ts");
const { record } = await import("../../plugins/account/route-log.ts");
const { logClear } = await import("../../plugins/shared/phidb.ts");
const { default: chain } = await import("../../plugins/account/chain.ts");
const { autoRoute } = await import("../../plugins/shared/auto-model.ts");

const model = id => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 });
const providers = pi => {
	pi.registerProvider(CLAUDE, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(FABLE)] });
	pi.registerProvider(CODEX, { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [model(SOL)] });
};

test("idle on Auto: the route moves, the label follows within one refresh, no turn sent", { timeout: 30000 }, async t => {
	logClear("route-event", home);
	setRole("plain", [{ provider: CLAUDE, id: FABLE }, { provider: CODEX, id: SOL }]);
	let api, changed = 0;
	const h = await piSession(t, () => say("unused"), { extensions: [providers, pi => { api = pi; chain(pi, { followMs: 50 }); pi.events.on("phi:auto-model:changed", () => changed++); }] });
	await h.session.setModel(h.session.modelRuntime.getModel(AUTO, "auto"));
	await h.session.reload(); // session_start with Auto selected, as on a real start
	const label = () => { const m = autoRoute(api).model; return m && `${m.provider}/${m.id}`; };
	assert.equal(label(), `${CLAUDE}/${FABLE}`, "Auto starts on Fable");

	record(home, `${CLAUDE}/${FABLE}`, "own", { kind: "limit", scope: "account", reset: Date.now() + 3600_000 });
	const until = Date.now() + 5000;
	while (label() !== `${CODEX}/${SOL}` && Date.now() < until) await new Promise(r => setTimeout(r, 20));
	assert.equal(label(), `${CODEX}/${SOL}`, "the label names the new route without a turn");
	assert.ok(changed >= 1, "the change is said on the bus, so the footer repaints");
	assert.equal(h.requests.length, 0, "no request was sent to refresh it");
	const was = changed;
	await new Promise(r => setTimeout(r, 300));
	assert.equal(changed, was, "an unchanged route says nothing");
});
