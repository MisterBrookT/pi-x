// @area job/subagents @speed commit
// 2026-12-26: Node loaded pi-subagents directly, and its imports of Pi found the copy in our node_modules: a whole second Pi of
// another version, 280 ms of every start. Rule: pi-subagents gets the modules of the Pi that runs it. Loaded with jiti, as Pi does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { createJiti } from "jiti";

test("pi-subagents takes no Pi module from node_modules", async () => {
	const own = [];
	registerHooks({ resolve(specifier, context, next) {
		if (context.parentURL?.includes("/node_modules/pi-subagents/") && /^(@earendil-works\/|typebox)/.test(specifier)) own.push(specifier);
		return next(specifier, context);
	} });
	const { default: register } = await createJiti(import.meta.url, { moduleCache: false }).import("../../plugins/subagents/index.ts");
	assert.equal(typeof register, "function");
	assert.deepEqual([...new Set(own)], []);
});
