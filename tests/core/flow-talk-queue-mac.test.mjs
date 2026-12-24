// @area chat @speed pr
// brook 11-11 (via 4u): "show a quiet 'queue N' count in the row above the input (Mac TUI and phone), only when N>0."
// brook 2026-12-11: the Mac TUI case, moved from phi's tests/core/flow-talk-queue-screens.test.mjs with the footer plugin.
import test from "node:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { startRecordedPi, until } from "../helpers/tui-recorder.mjs";
mkdirSync(".shots", { recursive: true });

let macText = "";
test("Mac TUI: 'queue 2' above the input while talk mode holds two items; gone after /talk off", { timeout: 90_000 }, async t => {
	const r = await startRecordedPi();
	t.after(() => r.stop());
	await until(() => r.probe.ctx && r.writes.length > 0, 10_000, "first paint");
	const T = await import("../../plugins/shared/talk.ts");
	const onScreen = re => r.screen.screen().some(l => re.test(l));
	T.setTalk(true);
	T.talkSend(r.probe.pi.sendMessage.bind(r.probe.pi), { customType: "phi-chat", content: "[chat from phi] done", display: true }, { triggerTurn: false });
	T.talkSend(r.probe.pi.sendMessage.bind(r.probe.pi), { customType: "subagent-notify", content: "Background task completed: worker", display: true }, { triggerTurn: false });
	await until(() => onScreen(/^\s*queue 2\s*$/), 10_000, "queue 2 on the Mac row");
	macText = r.screen.screen().join("\n");
	writeFileSync(".shots/talkq-mac.txt", macText);
	T.setTalk(false);
	await until(() => !onScreen(/queue \d/), 10_000, "row cleared");
});
