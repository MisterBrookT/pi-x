// @area tools @speed commit
// 2026-12-25: after pi-x moved to ~/.pix/live, mlschedule's watchdog relay still called the old path and 17 alerts failed. Other
// repos and launchd call these files by path: the docs name each one, and each must stay in place under ~/.pix/live.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url).pathname;
const CALLED = { "scripts/alert.mjs": "docs/method/alerts.md", "scripts/4u.mjs": "docs/method/4u-intake.md", "plugins/foryou/people-cli.ts": "package.json", "plugins/foryou/daemon.ts": "docs/method/4u-intake.md" };

test("every file other programs call by path is there, and its doc names it under ~/.pix/live", () => {
	for (const [file, doc] of Object.entries(CALLED)) {
		assert.ok(existsSync(root + file), `${file} is called from outside: moving it breaks them`);
		const text = readFileSync(root + doc, "utf8");
		if (file !== "plugins/foryou/daemon.ts") assert.ok(text.includes(`~/.pix/live/${file}`), `${doc} names ~/.pix/live/${file}`);
		assert.ok(!text.includes(".phi/live/personal"), `${doc} still names the old place`);
	}
});
