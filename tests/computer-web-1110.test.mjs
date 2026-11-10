// @area tools @speed fast
// brook 11-10: "Make the computer and web tool fixes" (audit ~/Desktop/pix-computer-web-audit.md, approved "okay").
// 1. delete the never-called recipe layer, keep WeChat find in wechat.ts
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("recipe layer is gone: no recipes dir, no cua.recipe, no doc line; WeChat find lives in wechat.ts", async () => {
	assert.ok(!existsSync("plugins/computer/recipes"), "plugins/computer/recipes removed");
	const { createCuaRuntime } = await import("../plugins/computer/computer-script.ts");
	const { cua } = createCuaRuntime({ operations: {}, confirm: async () => false });
	assert.equal(typeof cua.recipe, "undefined");
	for (const f of ["plugins/computer/index.ts", "plugins/computer/computer-script.ts", "plugins/computer/wechat.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /recipe/i, f);
	const w = await import("../plugins/computer/wechat.ts");
	assert.equal(typeof w.findChat, "function");
	assert.equal(typeof w.Refused, "function");
});
