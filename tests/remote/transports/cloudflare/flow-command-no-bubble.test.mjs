// @area ui-phone @speed pr
// brook 11-09 (iPad): typed /talk; the command ran but the page ALSO drew a '/talk' bubble, and while Pi worked it showed
// "Steering: /talk". brook 11-09: "talk mode" belongs in the bottom footer line, not the row above the input.
// A /command never becomes a bubble, a Steering row or a user message; it runs at once, busy or not; talk shows in the footer.
// The full journey (real session + hub + deployed page, iPad and iPhone) is scripts/verify-e2e-talk.mjs (deploy gate).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayAllowed } from "../../../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { statusPart } from "../../../../plugins/core/screen-state.ts";
import { remoteAppHtml } from "../../../../plugins/remote/web/build.ts";
import { piSession, say } from "../../../helpers/pi-session.mjs";

process.env.PHI_HOME ??= mkdtempSync(join(tmpdir(), "phi-cmd-")); // talk state stays out of ~/.phi
process.env.PHI_CHAT_OFF = "1";


test("Pi runs an extension command at once while busy (the remote's deliver relies on it): no user message, no steer", { timeout: 20_000 }, async t => {
	const { registerServices } = await import("../../../../plugins/remote/session/services.ts");
	const { default: registerChat } = await import("../../../../plugins/chat/index.ts");
	const { talkOn, setTalk } = await import("../../../../plugins/shared/talk.ts");
	let release; const held = new Promise(r => { release = r; });
	const h = await piSession(t, async () => { await held; return say("done"); }, { tools: [], extensions: [pi => registerServices(pi, [process.cwd()]), registerChat] });
	t.after(() => { release(); setTalk(false); });
	setTalk(false);
	void h.session.prompt("work");
	await h.until(() => h.requests.length >= 1);
	await h.session.sendUserMessage("/talk", { expandPromptTemplates: true, deliverAs: "steer" });
	assert.equal(talkOn(), true, "talk is on while Pi still works");
	release();
	await h.until(() => h.settledCount() >= 1);
	const users = h.session.messages.filter(m => m.role === "user").map(m => JSON.stringify(m.content));
	assert.equal(users.length, 1, "only 'work' is a user message");
	assert.ok(!users.some(u => u.includes("/talk")));
});
