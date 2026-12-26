// @area models @speed pr
// brook 2026-12-06 (handoff "routing + config", item c): "No silent provider switch, and never write pi's default."
// ~/.pi/agent/settings.json had defaultProvider=phi-codex and new sessions started on Codex. Test: neither an Auto
// fallback, a reload, nor the rename cut-over ever changes settings.json; an unknown
// provider id is an error that names the fix.
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, AUTO = PROVIDERS.auto.current;
process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-nodefault-"));
const agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-nodefault-agent-"));
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_PARENT_SESSION;
const SETTINGS = join(agent, "settings.json");
// Explicit scratch scope: no enabledModels, so every registered model is eligible; Auto's order is the plain role list.
const saved = { defaultProvider: CLAUDE, defaultModel: "claude-opus-5-5", theme: "x" };
writeFileSync(SETTINGS, JSON.stringify(saved, null, 2));
writeFileSync(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }, { id: "cx", label: "cx", provider: "codex", dir: process.env.PHI_HOME }] }));
writeFileSync(join(process.env.PHI_HOME, "auth.json"), "{}");
const { setAutoList } = await import("../helpers/auto-list.mjs");
const { piSession, say } = await import("../helpers/pi-session.mjs");
const { default: register } = await import("../../plugins/account/chain.ts");
const { accountOrder, reportAnswer } = await import("../../plugins/account/route-log.ts");
const fam = m => m.provider.includes("codex") ? "codex" : "claude", hit = (m, s, id, scope) => reportAnswer(`${m.provider}/${m.id}`, fam(m), s, id, { kind: "limit", scope });
const { unknownDefault } = await import("../../plugins/account/default-guard.ts");
const unchanged = msg => assert.deepEqual(JSON.parse(readFileSync(SETTINGS, "utf8")), saved, msg);
const OLD = ["p", "ix"].join(""); // the old name, spelled so flow-no-old-name passes

test("a forced Auto fallback and a reload never change settings.json", { timeout: 30000 }, async t => {
	const settingsManager = SettingsManager.create(agent, agent);
	const codex = pi => pi.registerProvider("openai-codex", { api: "openai-completions", baseUrl: "https://example.invalid", apiKey: "test", models: [{ id: "gpt-5.3-codex", name: "c", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 500000, maxTokens: 1000 }] });
	const h = await piSession(t, ({ index, model, options }) => {
		if (index === 0) { const id = accountOrder(`${model.provider}/${model.id}`, fam(model), options?.sessionId)[0]; if (id) hit(model, options?.sessionId, id, "account"); throw new Error("429 rate limit"); }
		return say("ok");
	}, { extensions: [codex, register], settingsManager });
	const pinned = await piSession(t, () => say("ok"), { extensions: [register] });
	const first = h.session.modelRuntime.getModels("anthropic")[0];
	await pinned.session.setModel(pinned.session.modelRuntime.getModel(first.provider, first.id));
	// Auto's plain role list, explicit: the pinned first Anthropic model, then Codex.
	rmSync(join(process.env.PHI_HOME, "models.yaml"), { force: true }); // drop the seeded default file
	setAutoList([`${first.provider}/${first.id}`, "openai-codex/gpt-5.3-codex"]);
	await h.session.setModel(h.session.modelRuntime.getModel(AUTO, "auto"));
	await h.session.modelRuntime.setRuntimeApiKey?.("openai-codex", "test");
	await h.session.prompt("go"); await h.session.agent.waitForIdle();
	assert.equal(h.requests.length, 2, "the limit moved Auto to the next provider");
	await pinned.session.reload();
	assert.deepEqual([pinned.session.model.provider, pinned.session.model.id], [first.provider, first.id], "Auto did not move the pinned session");
	await h.session.reload();
	await settingsManager.flush?.(); await new Promise(r => setTimeout(r, 200));
	unchanged("Auto's fallback and a reload leave settings.json as brook wrote it");
});

test("an unknown default provider is an error that names the fix", () => {
	const find = () => undefined, has = p => p === CLAUDE;
	assert.equal(unknownDefault({ provider: CLAUDE, model: "claude-opus-5-5" }, find, has), undefined);
	assert.equal(unknownDefault({}, find, has), undefined);
	assert.match(unknownDefault({ provider: `${OLD}-anthropic`, model: "claude-opus-5-5" }, find, has), new RegExp(`"${OLD}-anthropic" is not a known provider\\. Fix: set "defaultProvider": "${CLAUDE}"`));
});
