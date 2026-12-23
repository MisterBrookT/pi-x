// @area tools @speed commit
// brook 2026-12-05: "simple but good code. Phase 1 = packages/computer-use: find what phi actually uses, delete
// unreachable code (other providers, unused commands, dead options, compatibility shims), keep behavior phi uses identical."
// Phi runs computer use on macOS only, with the bundled signed helper app and the default options; Linux/Windows
// backends, the upstream config files and env knobs, the helper build/download/sign script and Helium are gone;
// the helper is installed by copying the bundled signed app.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { readdirSync } from "node:fs";
import { createJiti } from "jiti";

// brook 2026-12-05, step 3: "Move the package into plugins/: computer-use -> plugins/computer/ (merge with the glue
// there; one folder, one job per file)". Step 4: every file under 500 code lines.
const pkg = "plugins/computer";
const src = (f) => readFileSync(`${pkg}/${f}`, "utf8");

test("the backend lives in plugins/computer, one folder; packages/computer-use is gone", () => {
	assert.equal(existsSync("packages/computer-use"), false);
	assert.equal(existsSync(`${pkg}/helper/pi-computer-use.app`), false, "no signed app in the repo (pi-x public, 12-23): source only");
	assert.ok(existsSync(`${pkg}/helper/bridge.swift`), "the helper source ships");
	assert.ok(existsSync(`${pkg}/helper/LICENSE`), "upstream MIT license kept");
	assert.deepEqual(readdirSync(pkg, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(), ["helper", "native"]);
	assert.doesNotMatch(src("platform.ts"), /win32|linux|Unsupported/);
});

test("no plugins/computer file is over 500 code lines (none left in the file-size baseline)", () => {
	const baseline = JSON.parse(readFileSync(existsSync("tests/file-size-baseline.json") ? "tests/file-size-baseline.json" : ".base/tests/file-size-baseline.json", "utf8"));
	assert.deepEqual(Object.keys(baseline).filter((f) => f.startsWith(pkg) || f.startsWith("packages/computer-use")), []);
});

test("no dead options: no config files, no headless/helium/delivery env, no external socket, no session replay", () => {
	const bridge = src("bridge.ts");
	assert.doesNotMatch(bridge, /PI_COMPUTER_USE_(DELIVERY_POLICY|EVENT_DELIVERY|HELIUM_EXECUTABLE|HEADLESS|BROWSER_USE)|helium|isHeadlessMode|reconstructStateFromBranch/i);
	assert.doesNotMatch(src("macos-helper.ts"), /PI_CU_SOCKET_PATH|ELECTRON_RUN_AS_NODE/);
});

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
