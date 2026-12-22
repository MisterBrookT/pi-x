// @area job/subagents @speed commit
// brook 12-18: "choose the model by role from one config table he edits" (after oh-my-pi's modelRoles): ~/.phi/models.yaml,
// role -> ordered list, first signed-in model wins. No more parent's-family limit: a task's model is any signed-in model.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { setKnobs, tempKnobsHome } from "../helpers/knobs-file.mjs";
import { subagentRequest } from "../../plugins/subagents/simple-subagent.ts";
import { DEFAULT_MODELS_YAML, pickForRole, readRoleModels } from "../../plugins/shared/role-models.ts";
import { SUBAGENT_DEFAULTS } from "../../plugins/subagents/config.ts";
import { hostServices } from "../../plugins/shared/host-services.ts";
import { hostEvents } from "../helpers/host-events.mjs";

const file = join(tempKnobsHome(), "models.yaml");
let bump = 1;
const setTable = text => { if (text === undefined) return rmSync(file, { force: true }); writeFileSync(file, text); utimesSync(file, new Date(), new Date(Date.now() + 1000 * bump++)); };
const A = id => ({ provider: "phi-anthropic", id }), C = id => ({ provider: "phi-codex", id }), G = id => ({ provider: "google", id });
const all = [A("claude-opus-5-5"), A("claude-sonnet-5-5"), C("gpt-6.3-astra"), G("gemini-4-neon"), G("gemini-4-hydrogen")];
// Under Phi the host lends the live knobs (the plugin passes them as parent.knobs); without Phi they are undefined = the defaults.
const host = hostServices({ events: hostEvents() });
const opus = { model: A("claude-opus-5-5"), thinking: "high", available: all };
const phiOpus = () => ({ ...opus, knobs: host.readConfig?.().knobs });
const start = (agent, parent, model) => subagentRequest({ action: "start", tasks: [{ agent, task: "x", ...(model ? { model } : {}) }] }, parent).model;

test("12-18 brook: a missing models.yaml is written with the defaults", () => {
	setTable(undefined);
	assert.equal(readRoleModels().error, undefined);
	assert.equal(readFileSync(file, "utf8"), DEFAULT_MODELS_YAML);
});

const ROLES = `desk:
  - phi-anthropic/claude-opus-5-5:medium
meta:
  - phi-anthropic/claude-opus-5-5:medium
plain:
  - phi-anthropic/claude-opus-5-5
  - phi-codex/gpt-6.2-sol
worker:
  - phi-anthropic/claude-opus-5-5:low
  - phi-codex/gpt-6.3-astra:low
scout:
  - phi-anthropic/claude-sonnet-5-5:low
  - antigravity-acp/gemini-4-neon:low
`;

test("12-18 brook: the table drives desk/meta/plain/worker/scout picks", () => {
	setTable(ROLES);
	const pick = r => { const m = pickForRole(r, all); return m && `${m.provider}/${m.id}:${m.thinking ?? ""}`; };
	assert.equal(pick("desk"), "phi-anthropic/claude-opus-5-5:medium");
	assert.equal(pick("meta"), "phi-anthropic/claude-opus-5-5:medium");
	assert.equal(pick("plain"), "phi-anthropic/claude-opus-5-5:");
	assert.equal(start("worker", opus), "phi-anthropic/claude-opus-5-5:low");
	assert.equal(start("scout", opus), "phi-anthropic/claude-sonnet-5-5:low");
	assert.equal(pickForRole("nope", all), undefined);
});

test("12-18 brook: an unavailable first entry falls to the next; none available = the parent's model", () => {
	setTable("scout:\n  - phi-anthropic/claude-haiku-9:high\n  - google/gemini-4-hydrogen:minimal\nworker:\n  - x/y\n");
	assert.equal(start("scout", opus), "google/gemini-4-hydrogen:minimal");
	assert.equal(start("worker", opus), "phi-anthropic/claude-opus-5-5:low", "no entry signed in: the parent's, knob thinking");
	setKnobs({ subagents: { thinking: "same" } });
	assert.equal(start("worker", phiOpus()), "phi-anthropic/claude-opus-5-5:high", "with Phi: the host's knob");
	assert.equal(start("worker", opus), "phi-anthropic/claude-opus-5-5:low", "without Phi: the default");
	setKnobs(undefined);
	setTable(undefined);
});

test("12-18 brook: a bad file keeps the last valid roles with an error", () => {
	setTable(ROLES); readRoleModels();
	setTable("scout:\n  - not-a-model\n");
	const r = readRoleModels();
	assert.match(r.error, /models\.yaml: scout: "not-a-model" is not provider\/model-id; keeping the last valid roles/);
	assert.equal(start("scout", opus), "phi-anthropic/claude-sonnet-5-5:low");
	setTable("scout: [phi-anthropic/claude-sonnet-5-5:max]\n"); assert.match(readRoleModels().error, /thinking must be one of/);
	setTable("[: broken"); assert.ok(readRoleModels().error);
	setTable(undefined);
});

test("12-18 brook: an explicit task model wins and may be another vendor; unknown lists available ids", () => {
	setTable(undefined);
	assert.equal(start("worker", opus, "google/gemini-4-neon"), "google/gemini-4-neon:low");
	assert.equal(start("scout", opus, "gemini-4.neon"), "google/gemini-4-neon:low");
	assert.equal(start("scout", opus, "opus-5.5"), "phi-anthropic/claude-opus-5-5:low");
	const twice = { ...opus, model: C("gpt-6.3-astra"), available: [A("m-1"), C("m-1"), C("gpt-6.3-astra")] };
	assert.equal(start("worker", twice, "m-1"), "phi-codex/m-1:low", "a bare id under several providers: the parent's provider");
	assert.throws(() => start("worker", opus, "gpt-9"), /model gpt-9 is not a signed-in model; e\.g\. phi-anthropic\/claude-opus-5-5/);
	assert.equal(SUBAGENT_DEFAULTS.model, undefined, "the sonnet knob is gone");
});
