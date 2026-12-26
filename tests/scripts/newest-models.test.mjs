// @area tools @speed commit
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// tools 2026-12-26: a new version goes live only when each role's model family resolves to the newest model the running Pi lists.
// 12-25: pi-x read another Pi's catalog and stayed on older models without a word.
import test from "node:test";
import assert from "node:assert/strict";
import { outdated } from "../../scripts/newest-models.mjs";
import { resolveModel } from "../../plugins/shared/models.ts";
import { resolveEntry } from "../../plugins/shared/role-models.ts";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, CODEX = PROVIDERS.codex.current;

const PI = ["anthropic/claude-opus-5-5", "anthropic/claude-opus-5-10", "anthropic/claude-opus-5-20261001", "anthropic/claude-haiku-5", "openai-codex/gpt-6.2-sol", "openai-codex/gpt-6.10-sol", "openai-codex/gpt-7-astra"];
const list = keys => keys.map(k => ({ provider: k.split("/")[0], id: k.split("/")[1] }));
const from = keys => ref => resolveModel(ref, list(keys));
const ours = PI.map(k => k.replace("openai-codex/", `${CODEX}/`).replace(/^anthropic/, CLAUDE));

test("every family on Pi's newest model passes; 5-10 is newer than 5-5, a dated copy is none", () => {
	assert.deepEqual(outdated(list([...PI, ...ours]), resolveEntry, from(ours)), []);
});

test("an older list, a missing family and a Pi without its own models are each told", () => {
	assert.deepEqual(outdated(list([...PI, ...ours.filter(k => !/5-10|haiku/.test(k))]), resolveEntry, from(ours)),
		[`${CLAUDE}/opus is claude-opus-5-5, Pi has claude-opus-5-10`, `${CLAUDE}/haiku is no model, Pi has claude-haiku-5`]);
	assert.deepEqual(outdated(list(ours), resolveEntry, from(ours)), ["Pi lists no anthropic model", "Pi lists no openai-codex model"]);
	// Web search and 4u read their own list of the models.
	assert.deepEqual(outdated(list([...PI, ...ours]), resolveEntry, from(ours.filter(k => !/6\.10/.test(k)))), [`${CODEX}/sol is gpt-6.2-sol, Pi has gpt-6.10-sol`]);
});
