// Sessions that run something older than what is installed (tools 2026-12-26: VS Code started its own Pi 1.10.0, which has no
// Opus 5.6, and one session stayed on an old release for days). Named once per session: what is old and where it was started.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { phiHome, pixHome } from "../shared/phi-home.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";

/** Sessions move by themselves within minutes; one that has not after this long does not. */
const SETTLE_MS = 3_600_000;
const KEY = "health-old-versions";
interface Row { pid: number; name?: string; root?: string; loadedAt?: number; pi?: string; child?: boolean; held?: boolean }
/** `ids`: every session and version named so far. `text`: the alert that is open now, empty when none is. */
interface Told { ids: string[]; text: string; run: string }
const KEEP = 300;
export interface OldVersionsOptions { now?: number; pix?: string; phi?: string; piPackage?: string; alive?: (pid: number) => boolean; startedBy?: (pid: number) => string }

const json = <T>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return undefined; } };
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; } };

/** package.json of the `pi` on PATH. */
function installedPi(): string | undefined {
	const bin = (process.env.PATH ?? "").split(delimiter).map(d => join(d, "pi")).find(existsSync);
	if (!bin) return undefined;
	for (let d = dirname(realpathSync(bin)); d !== dirname(d); d = dirname(d)) if (json<{ name?: string }>(join(d, "package.json"))?.name === "@earendil-works/pi-coding-agent") return join(d, "package.json");
	return undefined;
}

/** The program a session was started from: the first parent that is not a shell. */
function parentProgram(pid: number): string {
	try {
		for (let p = pid, i = 0; i < 6; i++) {
			const [, up, command = ""] = /^\s*(\d+)\s+(.*)$/.exec(execFileSync("ps", ["-o", "ppid=,command=", "-p", String(p)], { encoding: "utf8", timeout: 5_000 }).trim()) ?? [];
			if (i && /Visual Studio Code/.test(command)) return "VS Code";
			if (i && /\btmux\b/.test(command)) return `tmux ${/ -L (\S+)/.exec(command)?.[1] ?? ""}`.trim();
			const app = i ? /\/([^/]+)\.app\//.exec(command)?.[1] : undefined;
			if (app) return app;
			p = Number(up); if (!(p > 1)) break;
		}
	} catch { /* it ended meanwhile */ }
	return "started from an unknown place";
}

const older = (a: string, b: string) => {
	const [x, y] = [a, b].map(v => v.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0));
	for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) < (y![i] ?? 0);
	return false;
};

/** What is installed now and since when. */
interface Installed { version: string; at: number }
function liveOf(home: string): Installed | undefined {
	try { const link = join(home, "live"); return { version: basename(realpathSync(link)), at: lstatSync(link).mtimeMs }; } catch { return undefined; }
}
function piOf(pkg: string | undefined): Installed | undefined {
	const version = pkg && json<{ version?: string }>(pkg)?.version;
	return version ? { version, at: statSync(pkg).mtimeMs } : undefined;
}

/** One old part of a session. `id` names the version it runs, not the live one: a newer release changes nothing about it. */
interface Behind { id: string; text: string; at: number }
const behind = (what: string, root: string | undefined, live: Installed | undefined): Behind[] =>
	root && live && basename(root) !== live.version ? [{ id: `${what} ${basename(root)}`, text: `${what} ${basename(root)}, live ${live.version}`, at: live.at }] : [];

/** kv: when each session fell behind, by name and by the version it runs. Kept through later releases, restarts of the check and
 *  of the session; gone once the session is seen without that old version. */
const SINCE = "health-behind-since";
type Since = Record<string, Record<string, number>>;
function sinceOf(found: { name: string; loadedAt: number; old: Behind[] }[]): Since {
	const before = kvGet<Since | null>(SINCE, null) ?? {}, seen: Since = {};
	for (const f of found) for (const o of f.old) (seen[f.name] ??= {})[o.id] = before[f.name]?.[o.id] ?? Math.max(o.at, f.loadedAt);
	const alive = new Set(found.map(f => f.name)), next = { ...Object.fromEntries(Object.entries(before).filter(([n]) => !alive.has(n)).slice(-KEEP)), ...seen };
	if (JSON.stringify(next) !== JSON.stringify(before)) kvSet(SINCE, next);
	return next;
}

/** The records of the sessions alive now. A helper is left out: it ends on the version it started with. */
function sessions(run: string, alive: (pid: number) => boolean): Row[] {
	const files = existsSync(run) ? readdirSync(run).filter(f => /^\d+\.json$/.test(f)) : [];
	return files.flatMap(f => json<Row>(join(run, f)) ?? []).filter(r => !r.child && alive(r.pid));
}

function tellOf(found: string[]): string {
	const many = found.length > 1;
	return `${found.length} ${many ? "sessions run" : "session runs"} an old version and will not move by ${many ? "themselves" : "itself"}: ${found.join(" | ")}. Open ${many ? "them" : "it"} again to get the new one`;
}

export async function checkOldVersions(o: OldVersionsOptions = {}): Promise<{ fail?: string; run?: string }> {
	const now = o.now ?? Date.now(), pix = o.pix ?? pixHome(), phi = o.phi ?? phiHome();
	const live = { pi: piOf(o.piPackage ?? installedPi()), pix: liveOf(pix), phi: liveOf(phi) };
	const all = sessions(join(pix, "run"), o.alive ?? isAlive).map(r => {
		const releases = [...behind("pix", r.root, live.pix), ...behind("phi", json<Row>(join(phi, "run", `${r.pid}.json`))?.root, live.phi)];
		const pi = r.pi && live.pi && older(r.pi, live.pi.version) ? [{ id: `Pi ${r.pi}`, text: `Pi ${r.pi}, installed ${live.pi.version}`, at: live.pi.at }] : [];
		return { r, name: r.name || String(r.pid), loadedAt: r.loadedAt ?? 0, old: [...pi, ...releases], reloads: releases.length > 0 };
	});
	const since = sinceOf(all);
	const found = all.flatMap(({ r, name, old, reloads }) => {
		// Its reload is due and something holds it (a turn, a draft, a job, a question): it moves when that ends.
		if (reloads && r.held) return [];
		// One part an hour behind names the session, with all its old parts.
		return old.some(x => now - since[name]![x.id]! >= SETTLE_MS) ? [{ ids: old.map(x => `${name} ${x.id}`), text: `${r.name || "a session"} (${(o.startedBy ?? parentProgram)(r.pid)}, pid ${r.pid}): ${old.map(x => x.text).join("; ")}` }] : [];
	});
	const saved = kvGet<Told | null>(KEY, null) ?? { ids: [], text: "", run: "" };
	// Before 2026-12-27 pix was saved as "pi-x": the same version, already named.
	const told: Told = { ...saved, ids: saved.ids.map(id => id.replace(/ pi-x (\S+)$/, " pix $1")) };
	// Named once: a restart, a newer release or another part falling behind is no news while it still runs a version already named.
	const news = found.filter(x => !x.ids.some(id => told.ids.includes(id)));
	if (!news.length) {
		// Cleared only when each named session is current or gone: a held reload or lost hours do not end the alert.
		const still = all.some(({ name, old }) => old.some(x => told.ids.includes(`${name} ${x.id}`)));
		if (!still && told.text) kvSet(KEY, { ...told, text: "" });
		return still && told.text ? { fail: told.text, run: told.run } : {};
	}
	const next: Told = { ids: [...new Set([...told.ids, ...news.flatMap(x => x.ids)])].slice(-KEEP), run: String(now), text: tellOf(news.map(x => x.text)) };
	kvSet(KEY, next);
	return { fail: next.text, run: next.run };
}
