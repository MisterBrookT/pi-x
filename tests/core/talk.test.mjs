// @area chat @speed commit
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/core/talk.test.mjs with the plugins they test.
// /talk (brook 11-08): while on, job reports and session replies queue instead of interrupting; footer shows "talk";
// /talk again delivers the queue at once.
import test from "node:test";
import assert from "node:assert/strict";
import { setTalk, talkSend, talkText, talkOn } from "../../plugins/core/talk.ts";



test("talk mode is on the bottom footer line, not the status row (brook 11-09)", async () => {
	const src = await import("node:fs").then(f => f.readFileSync(new URL("../../plugins/footer/index.ts", import.meta.url), "utf8"));
	assert.doesNotMatch(src, /statuses\.get\("phi-talk"\)/);
	assert.match(src, /notices: footerNotices\(rawStatuses\)/, "brook 11-11: footer notices = talk, health, 4u held");
});

test("subagent completion/failure notices (\"Background task failed: worker\") are held too", async () => {
	const { talkSender } = await import("../../plugins/core/talk.ts");
	const src = await import("node:fs").then(f => f.readFileSync(new URL("../../plugins/subagents/index.ts", import.meta.url), "utf8"));
	assert.match(src, /property === "sendMessage"\) return visibleSubagentSend\(talkSender\(target\)\)/, "the subagents plugin sends through talk mode");
	const sent = [], pi = { sendMessage: (m, o) => sent.push([m.content, o]) };
	const api = { sendMessage: talkSender(pi) };
	setTalk(true);
	api.sendMessage({ customType: "subagent-notify", content: "Background task failed: **worker**", display: true }, { triggerTurn: true });
	assert.equal(sent.length, 0, "held");
	assert.equal(talkText(), "talk mode" /* brook 11-09: no queued count */);
	setTalk(false);
	assert.equal(sent.length, 1); assert.match(sent[0][0], /Background task failed: \*\*worker\*\*/); assert.deepEqual(sent[0][1], { triggerTurn: true, deliverAs: "followUp" });
});

