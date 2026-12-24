// @area ui-phone @speed pr
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/remote/transports/cloudflare/flow-command-no-bubble.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
// brook 11-09 (iPad): typed /talk; the command ran but the page ALSO drew a '/talk' bubble, and while Pi worked it showed
// "Steering: /talk". brook 11-09: "talk mode" belongs in the bottom footer line, not the row above the input.
// A /command never becomes a bubble, a Steering row or a user message; it runs at once, busy or not; talk shows in the footer.
// The full journey (real session + hub + deployed page, iPad and iPhone) is scripts/verify-e2e-talk.mjs (deploy gate).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayAllowed } from "../../../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { statusPart } from "../../../../plugins/core/screen-state.ts";
import { setTalk } from "../../../../plugins/shared/talk.ts";
import { hostEvents } from "../../../helpers/host-events.mjs";
import { bindStatusHost, footerNotices, statusRowText } from "../../../../plugins/footer/status-text.ts";
import { createJiti } from "jiti";
import { remoteAppHtml } from "../../../../plugins/remote/web/build.ts";
import { piSession, say } from "../../../helpers/pi-session.mjs";

process.env.PHI_HOME ??= mkdtempSync(join(tmpdir(), "phi-cmd-")); // talk state stays out of ~/.phi
process.env.PHI_CHAT_OFF = "1";
// footer/index.ts imports with .js endings, so it loads through jiti like the other footer tests.
const { footerLine } = await createJiti(import.meta.url).import("../../../../plugins/footer/index.ts");

test("decisions: brook 11-09 'talk mode' sits in the bottom footer line, never the status row above the input", () => {
	bindStatusHost({ events: hostEvents() });
	assert.equal(statusPart("talk mode", true), undefined, "working: no talk row above the input");
	// brook 12-20: the footer became one line and its wording moved to footer/status-text.ts, so this asks the functions
	// instead of matching the footer's source: with talk on, the footer's notices say it and the row above the input does not.
	const statuses = new Map([["phi-background", "1 job running"]]);
	setTalk(true);
	try {
		assert.equal(footerNotices(statuses), "talk mode", "the footer's notices carry talk");
		assert.ok(!/talk/.test(statusRowText(statuses) ?? ""), `the row above the input has no talk: ${statusRowText(statuses)}`);
		const line = footerLine({ cwd: "~/w", branch: "(main)", stats: ["↑1k"], notices: footerNotices(statuses), model: "sol", right: "sol low" }, 80);
		assert.match(line, /↑1k {2}talk mode +sol low$/, "the one footer line shows it beside the stats");
	} finally { setTalk(false); }
	assert.equal(footerNotices(statuses), undefined, "talk off: no notice");
	assert.equal(statusPart("1 background job running").kind, "jobs", "the row still carries jobs");
});

