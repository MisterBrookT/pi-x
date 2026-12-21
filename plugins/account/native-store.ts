// Plain Pi's own files for the account plugin, under <Pi agent dir>/extensions/account: state/<record>.json (one file per
// named record), <kind>.log.jsonl (one line per failure), config.json (the account list and the routing rule). No
// SQLite and nothing shared with Phi; a Phi session uses host.ts's store instead (store.ts).
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AccountEntry } from "./store.ts";

const agentDir = (): string => process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const dir = (): string => join(agentDir(), "extensions", "account");
const KEEP_MS = 90 * 86400_000;
const DEFAULT_ACCOUNTS: AccountEntry[] = [{ id: "own", label: "own" }];

function readJson(path: string): { value?: Record<string, unknown>; missing: boolean; error?: string } {
	let text: string;
	try { text = readFileSync(path, "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return { missing: true }; return { missing: false, error: `${path}: ${(e as Error).message}` }; }
	try { return { missing: false, value: JSON.parse(text) }; } catch { return { missing: false, error: `${path} is not valid JSON` }; }
}
function writeAtomic(path: string, text: string): void {
	mkdirSync(dir(), { recursive: true });
	const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, text, { mode: 0o600 });
	renameSync(tmp, path);
}
const config = () => join(dir(), "config.json"), logFile = (kind: string) => join(dir(), `${kind.replace(/[^\w-]/g, "_")}.log.jsonl`);
// One file per record (state/<key>.json): two sessions writing different records never lose each other's update. A
// read-modify-write of one record (kvUpdate) takes that record's lock, so two sessions updating the same one do not either.
const keyFile = (key: string) => join(dir(), "state", `${encodeURIComponent(key)}.json`);
const cache = new Map<string, { stamp: string; value: unknown }>();
function readKey(key: string): unknown {
	const p = keyFile(key);
	let stamp = "missing"; try { const s = statSync(p); stamp = `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { cache.delete(p); return undefined; }
	const hit = cache.get(p);
	if (hit?.stamp === stamp) return hit.value;
	const r = readJson(p), value = r.value;
	cache.set(p, { stamp, value });
	return value;
}
function writeKey(key: string, value: unknown): void {
	mkdirSync(join(dir(), "state"), { recursive: true });
	const p = keyFile(key), tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
	writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	renameSync(tmp, p);
	cache.delete(p);
}
/** Run fn holding the lock named `name` (a directory made atomically; one older than 10 s is a dead holder's and is taken over). */
function locked<T>(name: string, fn: () => T): T {
	mkdirSync(join(dir(), "state"), { recursive: true });
	const lock = join(dir(), "state", `${encodeURIComponent(name)}.lock`);
	const until = Date.now() + 5000;
	for (;;) {
		try { mkdirSync(lock); break; }
		catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			try { if (Date.now() - statSync(lock).mtimeMs > 10_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
			if (Date.now() > until) throw new Error(`${name} is locked by another session`);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
		}
	}
	try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

export const nativeStore = {
	dir,
	kvGet<T>(key: string, fallback?: T): T { const v = readKey(key); return (v === undefined ? fallback : v) as T; },
	kvSet(key: string, value: unknown): void { writeKey(key, value); },
	/** Read, change and write one record while holding its lock. */
	kvUpdate<T>(key: string, fallback: T, fn: (current: T) => T): T {
		return locked(key, () => { const next = fn((readKey(key) ?? structuredClone(fallback)) as T); writeKey(key, next); return next; });
	},
	logAdd(kind: string, data: unknown, at = Date.now()): void {
		mkdirSync(dir(), { recursive: true });
		appendFileSync(logFile(kind), `${JSON.stringify({ at, data })}\n`, { mode: 0o600 });
	},
	logRead(kind: string, since = 0): { at: number; data: unknown }[] {
		const out: { at: number; data: unknown }[] = [], floor = Math.max(since, Date.now() - KEEP_MS);
		let text = ""; try { text = readFileSync(logFile(kind), "utf8"); } catch { return out; }
		for (const line of text.split("\n")) {
			if (!line) continue;
			try { const r = JSON.parse(line); if (typeof r?.at === "number" && r.at >= floor) out.push({ at: r.at, data: r.data }); } catch { /* a torn tail line */ }
		}
		return out;
	},
	/** config.json: a bad file is refused with the problem named (problem()); the list of accounts is never silently emptied. */
	accounts(): AccountEntry[] {
		const r = readJson(config());
		if (r.error) throw new Error(r.error);
		const list = r.value?.accounts;
		if (list === undefined) return DEFAULT_ACCOUNTS.map(a => ({ ...a }));
		if (!Array.isArray(list)) throw new Error(`${config()}: accounts must be a list`);
		list.forEach((a, i) => { if (!a || typeof a.id !== "string") throw new Error(`${config()}: accounts[${i}].id: missing`); });
		return list.map(a => ({ ...a, label: a.label ?? a.id }));
	},
	writeAccounts(list: AccountEntry[]): void {
		locked("config", () => {
			const r = readJson(config());
			if (r.error) throw new Error(`${r.error}; fix it, nothing was changed`);
			writeAtomic(config(), JSON.stringify({ ...(r.value ?? {}), accounts: list }, null, 2) + "\n");
		});
	},
	problem(): string | undefined { return readJson(config()).error; },
	routing(): unknown {
		const r = readJson(config());
		if (r.error) throw new Error(r.error);
		return r.value?.routing;
	},
};
