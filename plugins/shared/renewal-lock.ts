// One login renewal at a time across every process (a refresh token is single-use), for Claude (phi-anthropic/claude-auth.ts)
// and Codex (phi-codex/codex-auth.ts). A lock file holds "<pid> <random id>". It is taken over when its owner is dead; one
// that names no pid (written by an older version, or cut off mid-write) when it is 60 s old. A live owner keeps it.
import { randomUUID } from "node:crypto";
import { readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";

/** All requests of one renewal together end within this: older versions still running take any lock over after 60 s. */
export const RENEWAL_REQUEST_MS = 30_000;
const STALE_MS = 60_000, WAIT_MS = 65_000;
/** A lock this old is dead even if its pid is in use: another program got the number. */
const PID_REUSED_MS = 10 * 60_000;

const remove = (path: string) => { try { unlinkSync(path); } catch { /* already gone */ } };
const age = (path: string) => { try { return Date.now() - statSync(path).mtimeMs; } catch { return 0; } };
const holder = (path: string) => { try { return readFileSync(path, "utf8"); } catch { return ""; } };
/** Create the file with this text; false when it exists. */
function create(path: string, text: string): boolean {
	try { writeFileSync(path, text, { flag: "wx", mode: 0o600 }); return true; }
	catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
}
function alive(pid: number): boolean {
	try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}
function abandoned(path: string): boolean {
	const pid = Number(/^(\d+) /.exec(holder(path))?.[1]);
	return pid ? !alive(pid) || age(path) >= PID_REUSED_MS : age(path) >= STALE_MS;
}
/** Remove an abandoned lock; false when another process is at it. One process at a time judges and removes, so none removes
 * the lock of whoever took over first. */
function takeOver(path: string): boolean {
	const guard = `${path}.takeover`;
	if (!create(guard, "")) { if (age(guard) >= STALE_MS) remove(guard); return false; }
	try { if (abandoned(path)) remove(path); return true; } finally { remove(guard); }
}

/** Run `renew` holding the lock at `path`, unless the stored login is `fresh` by then (another process renewed it). */
export async function withRenewalLock(path: string, o: { fresh: () => boolean | Promise<boolean>; renew: () => Promise<void>; busy: string }): Promise<void> {
	const owner = `${process.pid} ${randomUUID()}`, deadline = Date.now() + WAIT_MS;
	while (!create(path, owner)) {
		if (await o.fresh()) return;
		if (abandoned(path) && takeOver(path)) continue;
		if (Date.now() >= deadline) throw new Error(o.busy);
		await new Promise(r => setTimeout(r, 100));
	}
	try { if (!await o.fresh()) await o.renew(); }
	finally { if (holder(path) === owner) remove(path); } // never a lock someone else holds by now
}
