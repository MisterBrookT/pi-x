// @area chat @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/talk.test.mjs with the plugins they test.
// /talk (brook 11-08): while on, job reports and session replies queue instead of interrupting; footer shows "talk";
// /talk again delivers the queue at once.
import test from "node:test";
import assert from "node:assert/strict";
import { setTalk, talkSend, talkText, talkOn } from "../../plugins/shared/talk.ts";


test("subagent completion/failure notices (\"Background task failed: worker\") are held too", async () => {
	const { createJiti } = await import("jiti");
	const { toolsOnly } = await createJiti(import.meta.url).import("../../plugins/subagents/index.ts");
	const { hostEvents } = await import("../helpers/host-events.mjs");
	const sent = [];
	const api = toolsOnly({ events: hostEvents(), sendMessage: (m, o) => sent.push([m.content, o]) });
	setTalk(true);
	api.sendMessage({ customType: "subagent-notify", content: "Background task failed: **worker**", display: true }, { triggerTurn: true });
	assert.equal(sent.length, 0, "held");
	assert.equal(talkText(), "talk mode" /* brook 11-09: no queued count */);
	setTalk(false);
	assert.equal(sent.length, 1); assert.match(sent[0][0], /Background task failed: \*\*worker\*\*/); assert.deepEqual(sent[0][1], { triggerTurn: true, deliverAs: "followUp" });
});

