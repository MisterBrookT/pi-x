// @area tools @speed commit
import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const pkg = "plugins/computer";

test("macOS observe never forwards the windowId 0 'unpaired' sentinel to the helper's look command", async () => {
	const jiti = createJiti(import.meta.url);
	const { macosBackend } = await jiti.import(`../../${pkg}/macos-backend.ts`);
	const { macosHelper } = await jiti.import(`../../${pkg}/macos-helper.ts`);
	const sent = [];
	const saved = macosHelper.command;
	macosHelper.command = async (cmd, args) => { assert.equal(cmd, "look"); sent.push(args); throw new Error("stop"); };
	try {
		const observeWith = async (windowId) => { await macosBackend.observe({ target: { pid: 1, windowId, rootRef: "w2" }, readText: "never" }).catch(() => undefined); return sent.at(-1); };
		for (const bad of [0, -1, Number.NaN, undefined]) {
			const args = await observeWith(bad);
			assert.ok(!("windowId" in JSON.parse(JSON.stringify(args))), `windowId ${bad} is absent on the wire`);
			assert.equal(args.windowRef, "w2");
		}
		assert.equal((await observeWith(4242)).windowId, 4242);
	} finally { macosHelper.command = saved; }
});
