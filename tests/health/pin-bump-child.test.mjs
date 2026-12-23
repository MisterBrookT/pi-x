// @area health @speed pr
// tools 2026-12-24: "the session never blocks on git, gh or npm. Keep one bump at a time across sessions, keep failures
// logged, and make sure a session reload or exit can't leave a half-done bump that blocks the next tick." A bump inside a
// session's process froze it for 3.5 min, and the release watch rolled back a healthy release (b65e5d6a+01e204d1).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOME = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "pin-child-")), BIN = join(HOME, "bin"), CALLS = join(HOME, "calls");
writeFileSync(join(HOME, "config.json"), JSON.stringify({ release: { packages: [{ name: "personal", repo: "https://github.com/o/pkg.git" }] } }));
mkdirSync(BIN);
process.env.PATH = `${BIN}${delimiter}${process.env.PATH}`;
test.after(() => rmSync(HOME, { recursive: true, force: true, maxRetries: 5 }));

const SHA = "a".repeat(40), manifest = Buffer.from(JSON.stringify({ phi: { base: `git+https://github.com/o/phi.git#${SHA}` } })).toString("base64");
/** gh and git that take `secs` per call; the pin equals phi main, so a tick ends after one call of each. */
function fakes(secs) {
	rmSync(CALLS, { force: true });
	writeFileSync(join(BIN, "gh"), `#!/bin/sh\necho "gh start" >> "${CALLS}"\nsleep ${secs}\necho "gh end" >> "${CALLS}"\necho ${manifest}\n`);
	writeFileSync(join(BIN, "git"), `#!/bin/sh\nsleep ${secs}\necho "git end" >> "${CALLS}"\necho "${SHA} refs/heads/main"\n`);
	for (const f of ["gh", "git"]) chmodSync(join(BIN, f), 0o755);
}
const calls = () => existsSync(CALLS) ? readFileSync(CALLS, "utf8").trim().split("\n") : [];
const until = async (ok, ms = 20_000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error(`timed out; calls: ${calls()}`); await new Promise(r => setTimeout(r, 25)); } };
const bump = await import("../../plugins/health/pin-bump.ts");
/** The bump does not hold its session open, so the test must stay up for it. */
const pinBumpRun = async o => { const up = setInterval(() => {}, 1000); try { await bump.pinBumpRun(o); } finally { clearInterval(up); } };
const { logRead } = await import("../../plugins/core/phidb.ts");
const problems = () => logRead("health").map(r => r.data.problem);

test("a slow git and gh never stop the session's event loop", async () => {
	fakes(2);
	let last = Date.now(), worst = 0;
	const timer = setInterval(() => { worst = Math.max(worst, Date.now() - last); last = Date.now(); }, 20);
	try { await pinBumpRun(); await until(() => calls().includes("git end")); await new Promise(r => setTimeout(r, 60)); } finally { clearInterval(timer); }
	assert.ok(worst < 1000, `the loop stood still for ${worst} ms`);
});

test("one bump at a time across sessions", async () => {
	fakes(1);
	await Promise.all([pinBumpRun(), pinBumpRun(), pinBumpRun()]);
	assert.deepEqual(calls(), ["gh start", "gh end", "git end"]);
	assert.deepEqual(problems(), [], "a bump already running is not a failure");
});

test("the bump finishes after its session exits", async () => {
	fakes(1);
	const url = new URL("../../plugins/health/pin-bump.ts", import.meta.url).href;
	const session = spawn(process.execPath, ["--input-type=module", "-e", `const { pinBumpRun } = await import(${JSON.stringify(url)}); void pinBumpRun(); setTimeout(() => process.exit(0), 700);`], { stdio: "ignore" });
	await new Promise(r => session.once("exit", r));
	assert.ok(!calls().includes("git end"), "still running when the session is gone");
	await until(() => calls().includes("git end"));
});

test("the whole tick has a time limit; it is logged and the next tick runs", async () => {
	fakes(30);
	const start = Date.now();
	await pinBumpRun({ limitMs: 1500 });
	assert.ok(Date.now() - start < 15_000);
	assert.match(problems().join("\n"), /pin bump failed: gh api .* time limit/);
	fakes(0);
	await pinBumpRun();
	assert.ok(calls().includes("git end"), "nothing left behind blocks it");
});

test("a bump process that cannot start is logged, not thrown", async () => {
	await pinBumpRun({ node: join(HOME, "no-such-node") });
	assert.match(problems().join("\n"), /pin bump process did not run: .*ENOENT/);
});
