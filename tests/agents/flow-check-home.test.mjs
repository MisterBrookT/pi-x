// @area agents @speed commit
// 2026-12-20: "Checks never touch the real home."
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Existing unit fixtures fake Pi in process; only the last one restores an inherited value.
const fixtures = new Set(["tests/agents/index.test.mjs", "tests/agents/flow-desk.test.mjs", "tests/subagents/flow-child-keeps-model.test.mjs"]);
function unsafe(code) {
	return /PHI_AGENT["']?\s*[:=](?!=)|\bpi\b[^\n]*--(?:role|agent)\b/.test(code)
		&& !/check-home\.mjs|hermetic\.mjs/.test(code)
		&& !(code.includes("PHI_HOME") && code.includes("PI_CODING_AGENT_DIR") && /mkdtemp|mktemp/.test(code));
}
test("personal scripts and tests launch roles only in disposable homes", () => {
	assert.ok(unsafe("PHI_AGENT=desk pi"));
	assert.ok(unsafe("pi --role meta"));
	const paths = execFileSync("git", ["ls-files", "-z", "scripts", "tests"], { encoding: "utf8" });
	for (const path of paths.split("\0")) {
		if (!path || /\.[^/]+$/.test(path) && !/\.(?:[cm]?[jt]s|sh|py)$/.test(path)) continue;
		const code = readFileSync(path, "utf8").replace(/^\s*(?:\/\/|#).*$/gm, "");
		if (fixtures.has(path) && !/\b(?:spawn|exec|fork|launchPi)\w*\(/.test(code)) continue;
		assert.ok(!unsafe(code), path);
	}
});

// Stop at role lookup even on a broken build: the probe must never reach a real claim.
test("the pinned helper isolates a session; accidental real-home claims stop before role lookup", () => {
	execFileSync(process.execPath, ["tests/helpers/check-home.mjs", process.execPath, "--input-type=module", "-e", `
		import agents from './plugins/agents/index.ts';
		import { userInfo } from 'node:os';
		import assert from 'node:assert/strict';
		import { hostEvents } from './tests/helpers/host-events.mjs';
		const handlers = {}, notes = [];
		// The refusal is the Phi host's: install it on the test bus the way Phi does.
		agents({ on: (k, f) => handlers[k] = f, registerTool() {}, registerCommand() {}, events: hostEvents() },
			async () => { throw Error('role lookup'); });
		async function start(role, expected) {
			process.env.PHI_AGENT = role;
			await handlers.session_start({}, { sessionManager: { getEntries: () => [] }, ui: { notify: m => notes.push(m) } });
			assert.match(notes.pop(), expected);
		}
		await start('desk', /role lookup/);
		process.env.PHI_HOME = userInfo().homedir + '/.phi';
		for (const role of ['desk', 'meta']) await start(role, /PHI_CHECK=1/);
		delete process.env.PHI_CHECK;
		process.env.PI_SESSION_ID = 'parent';
		await start('desk', /Nested PHI_AGENT=desk/);
	`]);
});
