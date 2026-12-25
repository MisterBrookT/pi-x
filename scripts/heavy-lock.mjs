#!/usr/bin/env node
// brook 2026-12-21 (dev-loop, via tools): "the explicit slow/browser test command takes one machine-wide lock on the Mac:
// waits its turn, prints who holds it, a stale lock of a dead pid is taken over; shared by phi and phi-personal." Three
// workers running browser tests at once overloaded the Mac. The lock is one more slot beside the job plugin's heavy slots
// (phi-personal plugins/job/slots.ts): a file in ~/.phi/slots created with O_EXCL holding {pid, session, cmd, at}.
//   node scripts/heavy-lock.mjs -- <command...>   run any heavy command under the lock (exit code passed through)
// In code: `const release = await heavyLock("what")` ... `release()`; the lock also goes when the process exits.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const LOCK = process.env.PHI_HEAVY_LOCK ?? join(process.env.PHI_HOME ?? join(homedir(), ".phi"), "slots/test-heavy");
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const holder = path => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; } };
/** No live owner: its pid is gone, or the file stayed unreadable for 2 s (a writer that died mid-write). */
const stale = path => { const h = holder(path); if (h) return !alive(h.pid); try { return Date.now() - statSync(path).mtimeMs > 2000; } catch { return true; } };

/** Take the lock once if free or stale. -> true when `pid` now holds it. */
export function tryLock(what, { path = LOCK, pid = process.pid } = {}) {
	mkdirSync(dirname(path), { recursive: true });
	for (let tries = 0; tries < 2; tries++) {
		try { const fd = openSync(path, "wx"); writeSync(fd, JSON.stringify({ pid, session: process.env.PI_SESSION_NAME ?? "", cmd: what, at: Date.now() })); closeSync(fd); return true; }
		catch (e) { if (e.code !== "EEXIST") throw e; }
		if (!stale(path)) return false;
		rmSync(path, { force: true });
	}
	return false;
}

const told = (h, path) => `[heavy-lock] waiting: held by pid ${h?.pid ?? "?"} (${h?.cmd ?? "unknown"}${h?.session ? `, ${h.session}` : ""}) since ${h?.at ? new Date(h.at).toLocaleTimeString() : "?"} (${path})`;

/** Wait for the lock (saying who holds it, once per holder), then hold it until release() or exit. */
export async function heavyLock(what, { path = LOCK, log = m => console.error(m), every = 2000 } = {}) {
	let last;
	while (!tryLock(what, { path })) {
		const h = holder(path);
		if (h?.pid !== last) { last = h?.pid; log(told(h, path)); }
		await new Promise(r => setTimeout(r, every)); // poll interval of a wait-for-condition loop
	}
	const release = () => { if (holder(path)?.pid === process.pid) rmSync(path, { force: true }); };
	process.once("exit", release);
	for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => { release(); process.exit(130); });
	return release;
}

if (import.meta.main) {
	const i = process.argv.indexOf("--"), cmd = i > 0 ? process.argv.slice(i + 1) : [];
	if (!cmd.length) { console.error("usage: node scripts/heavy-lock.mjs -- <command...>"); process.exit(2); }
	const release = await heavyLock(cmd.join(" "));
	const r = spawnSync(cmd[0], cmd.slice(1), { stdio: "inherit" });
	release();
	process.exit(r.status ?? 1);
}
