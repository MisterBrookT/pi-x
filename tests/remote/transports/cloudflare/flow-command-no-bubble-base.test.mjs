// @area ui-phone @speed pr
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/remote/transports/cloudflare/flow-command-no-bubble.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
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

test("decisions: brook 11-09 'talk mode' sits in the bottom footer line, never the status row above the input", () => {
	assert.equal(statusPart("talk mode", true), undefined, "working: no talk row above the input");
	// The row's text (footer statusRowText) no longer takes the phi-talk status; the footer's stats line does.
	const footer = readFileSync(new URL("../../../../plugins/footer/index.ts", import.meta.url), "utf8");
	const rowFn = footer.slice(footer.indexOf("export function statusRowText"), footer.indexOf("const waitsText"));
	assert.ok(!rowFn.includes("phi-talk"), "status row text has no talk");
	// 11-10 (core step 4d): the footer part's talk = the footer slot; Mac and phone both read it (screen-behaviour.test.mjs).
	// brook 11-11: the footer's notices slot = talk, health, then "4u N held" (footer-slots-mac.test.mjs).
	assert.match(footer, /notices: footerNotices\(rawStatuses\)/, "the store's footer.notices carries the footer slot");
	assert.match(footer, /\[f\.metrics, f\.notices\]/, "the bottom stats line shows it beside the stats");
	assert.equal(statusPart("1 background job running").kind, "jobs", "the row still carries jobs");
});

