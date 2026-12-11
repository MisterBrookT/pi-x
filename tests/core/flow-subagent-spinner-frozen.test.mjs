// @area background/subagents @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url);
const { withAnimatedSubagentWidgets } = await jiti.import("../../plugins/shared/subagent-spinner.ts");

test("read-only ctx functions pass through the wrapper unchanged (Pi 1.5 executeTool; brook 11-10 helpers failed)", () => {
	const ctx = { mode: "tui", ui: { setWidget() {} } };
	const executeTool = async () => "ran";
	Object.defineProperty(ctx, "executeTool", { value: executeTool, writable: false, configurable: false, enumerable: true });
	const w = withAnimatedSubagentWidgets(ctx);
	assert.equal(w.executeTool, executeTool);
});
