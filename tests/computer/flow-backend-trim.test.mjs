// @area tools @speed commit
// brook 2026-12-05: "simple but good code. Phase 1 = packages/computer-use: find what phi actually uses, delete
// unreachable code (other providers, unused commands, dead options, compatibility shims), keep behavior phi uses identical."
// Pix runs computer use on macOS only, with the bundled signed helper app and the default options; Linux/Windows
// backends, the upstream config files and env knobs, the helper build/download/sign script and Helium are gone;
// the helper is installed by copying the bundled signed app.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";

const pkg = "packages/computer-use";
const src = (f) => readFileSync(`${pkg}/${f}`, "utf8");

test("only the macOS backend is left", () => {
	for (const p of ["src/platform/linux", "src/platform/windows", "src/config.ts", "scripts", "src/platform/macos/helper-path.mjs", "assets", "prebuilt/macos/arm64", "prebuilt/macos/x64"]) {
		assert.equal(existsSync(`${pkg}/${p}`), false, `${p} is deleted`);
	}
	assert.ok(existsSync(`${pkg}/prebuilt/macos/universal/pi-computer-use.app/Contents/MacOS/bridge`), "the signed helper app stays");
	assert.doesNotMatch(src("src/platform/index.ts"), /win32|linux|Unsupported/);
});

test("no dead options: no config files, no headless/helium/delivery env, no external socket, no session replay", () => {
	const bridge = src("src/bridge.ts");
	assert.doesNotMatch(bridge, /PI_COMPUTER_USE_(DELIVERY_POLICY|EVENT_DELIVERY|HELIUM_EXECUTABLE|HEADLESS|BROWSER_USE)|helium|isHeadlessMode|reconstructStateFromBranch/i);
	assert.doesNotMatch(src("src/platform/macos/helper.ts"), /PI_CU_SOCKET_PATH|ELECTRON_RUN_AS_NODE/);
});

test("macOS observe never forwards the windowId 0 'unpaired' sentinel to the helper's look command", async () => {
	const jiti = createJiti(import.meta.url);
	const { macosBackend } = await jiti.import(`../../${pkg}/src/platform/macos/backend.ts`);
	const { macosHelper } = await jiti.import(`../../${pkg}/src/platform/macos/helper.ts`);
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
