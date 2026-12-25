// Run a foreground check; as in hermetic.mjs, both stores live under one disposable HOME.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [command = "pi", ...args] = process.argv.slice(2);
const home = mkdtempSync(join(tmpdir(), "phi-check-"));
try {
	const env = { ...process.env, HOME: home, PHI_CHECK: "1", PHI_HOME: join(home, ".phi"), PI_CODING_AGENT_DIR: join(home, ".pi/agent") };
	delete env.PI_SESSION_ID;
	delete env.PHI_REMOTE_PORT;
	for (const dir of [env.PHI_HOME, env.PI_CODING_AGENT_DIR]) mkdirSync(dir, { recursive: true });
	const child = spawnSync(command, args, { stdio: "inherit", env });
	if (child.error) throw child.error;
	process.exitCode = child.status ?? 1;
} finally {
	rmSync(home, { recursive: true, force: true, maxRetries: 2 });
}
