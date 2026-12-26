// @area ui-mac @speed commit
// @passes-on-base it only drops a test of phi's own Otty CLI choice, which phi #397 removes
// brook 11-08: when a Pi exits (/quit, crash), its Otty tab closes too; the sidebar shows only live Pis.
import test from "node:test";
import assert from "node:assert/strict";
import { closeOwnPaneLater } from "../../plugins/terminal-support/close-tab.ts";

test("/quit closes its own pane, detached, a moment later", () => {
	const calls = [];
	assert.equal(closeOwnPaneLater("p_1a1b_2b", "otty", (c, a) => calls.push([c, a])), true);
	assert.match(calls[0][1][1], /sleep 1; otty pane close p_1a1b_2b --force -y/);
	assert.equal(closeOwnPaneLater(undefined, "otty", () => calls.push(1)), false, "not in Otty: nothing");
	assert.equal(closeOwnPaneLater("p_x; rm -rf /", "otty", () => calls.push(1)), false, "odd id: nothing");
});
