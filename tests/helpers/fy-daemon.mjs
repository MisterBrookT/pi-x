// The real 4u daemon in a scratch home, one round per run(). A stub `pi` keeps the prompt and answers `reply`; the commands
// that would reach the network or the Mac are stubs that fail.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function fyDaemon(sources, reply = "{}") {
	const home = mkdtempSync(join(tmpdir(), "fy-daemon-")), data = join(home, "4u"), bin = join(home, "bin"), prompt = join(home, "prompt.txt");
	for (const d of [join(home, ".phi"), data, bin]) mkdirSync(d);
	writeFileSync(join(home, ".phi", "config.json"), JSON.stringify({ foryou: { me: "brook", sources } }));
	writeFileSync(join(home, "reply.txt"), reply);
	writeFileSync(join(bin, "pi"), `#!/bin/sh\ncat > "${prompt}"\ncat "${join(home, "reply.txt")}"\n`, { mode: 0o755 });
	for (const c of ["curl", "security", "defaults", "ioreg", "lark-cli", "open"]) writeFileSync(join(bin, c), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	/** One round -> the prompt the model got ("" = no model call). */
	const run = () => {
		writeFileSync(prompt, "");
		const r = spawnSync(process.execPath, [new URL("../../plugins/foryou/daemon.ts", import.meta.url).pathname, "--once"], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: home, PHI_HOME: join(home, ".phi"), PHI_HOME_OVERRIDE: home, PHI_PROACTIVE_DIR: data, PATH: `${bin}:${process.env.PATH}` } });
		assert.equal(r.status, 0, r.stderr);
		return readFileSync(prompt, "utf8");
	};
	return { home, data, run, log: () => readFileSync(join(data, "daemon.log"), "utf8") };
}
/** A made-up source whose messages are all new. */
export const saying = (id, text) => ({ kind: "command", id, name: id, always: true, command: `echo '${JSON.stringify([{ id: `${id}-1`, time: "2026-01-01 10:00", sender: "Elm", text }])}'` });
