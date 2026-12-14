// @area background/subagents @speed commit
// brook 11-20: "subagents get a cheaper model by default for scouts." knobs.json subagents.model: "sonnet" (default) gives
// scouts the parent's family Sonnet; "same" keeps the parent's model. Workers keep the parent's model; an explicit task model wins.
import test from "node:test";
import assert from "node:assert/strict";
import { setKnobs } from "../helpers/knobs-file.mjs";
import { subagentRequest } from "../../plugins/subagents/simple-subagent.ts";
import { configDefaults, parseConfig } from "../../plugins/core/config.ts";

const opus = { model: { provider: "anthropic", id: "claude-opus-5-5" }, thinking: "high", available: [{ provider: "anthropic", id: "claude-opus-5-5" }, { provider: "anthropic", id: "claude-sonnet-5-5" }, { provider: "anthropic", id: "claude-sonnet-4-5" }] };
const codex = { model: { provider: "openai", id: "gpt-5.5" }, thinking: "high", available: [{ provider: "openai", id: "gpt-5.5" }, { provider: "anthropic", id: "claude-sonnet-5-5" }] };
const start = (agent, parent, model) => subagentRequest({ action: "start", tasks: [{ agent, task: "x", ...(model ? { model } : {}) }] }, parent).model;

// Rule: the knob defaults to sonnet and accepts only same | sonnet.
test("11-20 brook: subagents.model knob, default sonnet", () => {
	assert.equal(configDefaults().knobs.subagents.model, "sonnet");
	parseConfig({ knobs: { subagents: { model: "same" } } }); assert.throws(() => parseConfig({ knobs: { subagents: { model: "opus" } } }));
});
// Rule: under an Opus parent a scout gets the same-generation Sonnet by default.
test("11-20 brook: scout gets sonnet under an opus parent", () => { setKnobs(undefined); assert.equal(start("scout", opus), "anthropic/claude-sonnet-5-5:low"); });
// Rule: a worker keeps the parent's model.
test("11-20 brook: worker keeps parent model", () => { setKnobs(undefined); assert.equal(start("worker", opus), "anthropic/claude-opus-5-5:low"); });
// Rule: knob "same" keeps the parent's model for scouts.
test("11-20 brook: knob same keeps parent for scouts", () => { setKnobs({ subagents: { model: "same" } }); assert.equal(start("scout", opus), "anthropic/claude-opus-5-5:low"); setKnobs(undefined); });
// Rule: an explicit task model always wins.
test("11-20 brook: explicit model wins", () => {
	setKnobs(undefined);
	assert.equal(start("scout", opus, "opus-5-5"), "anthropic/claude-opus-5-5:low");
	assert.equal(start("worker", opus, "sonnet-5-5"), "anthropic/claude-sonnet-5-5:low");
});
// Rule: with no Sonnet in the parent's family (a Codex parent) the scout silently uses the parent's model.
test("11-20 brook: codex parent falls back to its own model", () => { setKnobs(undefined); assert.equal(start("scout", codex), "openai/gpt-5.5:low"); });

// brook 12-14 (/pulse: workers spent 20k-token thinking turns at 200k context): worker and scout think low by default;
// knobs.subagents.thinking overrides it (same = the parent's level).
test("12-14 brook: worker and scout think low by default; the knob sets it, same = the parent's", () => {
	setKnobs(undefined);
	assert.equal(start("worker", opus), "anthropic/claude-opus-5-5:low");
	assert.equal(start("scout", opus), "anthropic/claude-sonnet-5-5:low");
	setKnobs({ subagents: { thinking: "medium" } }); assert.equal(start("worker", opus), "anthropic/claude-opus-5-5:medium");
	setKnobs({ subagents: { thinking: "same" } }); assert.equal(start("worker", opus), "anthropic/claude-opus-5-5:high");
	assert.throws(() => parseConfig({ knobs: { subagents: { thinking: "max" } } }));
	setKnobs(undefined);
});
