// One temp root per test run: $TMPDIR/pt/<pid>-xxxxxx (tools 2026-12-25). The runner (test-run.mjs, ratchet.mjs) makes it and its
// test processes inherit it as TMPDIR; a file run by hand makes its own (tests/helpers/hermetic.mjs). It goes when the run ends. A
// killed run cannot do that, so the next one removes the roots whose process is gone. Only `pt` is listed, never the temp folder.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Is `dir` a root or inside one? */
export const inTestRoot = (dir = tmpdir()) => /\/pt\/\d+-\w{6}(\/|$)/.test(dir);
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };

/** Stop every tmux server with its socket under `root`, by full path. -> false when one may still run. A terminal host's socket
 *  (*.sock) is left alone: the host ends by itself soon after its hub. */
function stopServers(root) {
	let ok = true;
	for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
		if (!e.isSocket() || e.name.endsWith(".sock")) continue;
		// eslint-disable-next-line no-restricted-syntax -- a dead run's own server, by full path inside its root
		const r = spawnSync("tmux", ["-S", join(e.parentPath, e.name), "kill-server"], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], timeout: 5_000, killSignal: "SIGKILL" });
		if (r.status !== 0 && !/no server running|Connection refused|No such file/.test(r.stderr ?? "")) ok = false;
	}
	return ok;
}
/** Remove the roots in `pt` whose process is gone. -> their names. A root whose server could not be stopped stays: its socket is the
 *  only way to reach that server. */
export function sweepTestRoots(pt, { alive = pidAlive, stop = stopServers } = {}) {
	const gone = [];
	for (const name of readdirSync(pt)) {
		const pid = /^(\d+)-\w{6}$/.exec(name)?.[1], root = join(pt, name);
		if (!pid || alive(Number(pid))) continue;
		try { if (stop(root)) { rmSync(root, { recursive: true, force: true, maxRetries: 2 }); gone.push(name); } } catch { /* another run removes it now, or the next one does */ }
	}
	return gone;
}
/** A new root in `base`, after a sweep; this process removes it on exit. jiti's compile cache in it is a link to the shared one. */
export function makeTestRoot(base = tmpdir()) {
	const pt = join(base, "pt"); mkdirSync(pt, { recursive: true }); sweepTestRoots(pt);
	const root = mkdtempSync(join(pt, `${process.pid}-`));
	mkdirSync(join(base, "jiti"), { recursive: true }); symlinkSync(join(base, "jiti"), join(root, "jiti"));
	process.on("exit", () => { try { rmSync(root, { recursive: true, force: true, maxRetries: 2 }); } catch { /* the next run removes it */ } });
	return root;
}
let own;
/** The TMPDIR for this runner's test processes: one root for the whole run, or the one it is already in. */
export const runTemp = () => own ??= inTestRoot() ? tmpdir() : makeTestRoot();
