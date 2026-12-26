// Sessions that run something older than what is installed (tools 2026-12-26: VS Code started its own Pi 1.10.0, which has no
// Opus 5.6, and one session stayed on an old release for days). Named once per session: what is old and where it was started.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { phiHome } from "../shared/phi-home.ts";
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

/** The live release of a home, once it has been live long enough. */
function settledLive(home: string, now: number): string | undefined {
	try { const link = join(home, "live"); return now - lstatSync(link).mtimeMs >= SETTLE_MS ? realpathSync(link) : undefined; } catch { return undefined; }
}
const behind = (what: string, root: string | undefined, live: string | undefined) => root && live && basename(root) !== basename(live) ? [`${what} ${basename(root)}, live ${basename(live)}`] : [];

/** What is installed now, each part only once it has settled. */
function newest(o: OldVersionsOptions, homes: { pix: string; phi: string }, now: number): { pi?: string; pix?: string; phi?: string } {
	const pkg = o.piPackage ?? installedPi();
	return { pi: pkg && now - statSync(pkg).mtimeMs >= SETTLE_MS ? json<{ version?: string }>(pkg)?.version : undefined, pix: settledLive(homes.pix, now), phi: settledLive(homes.phi, now) };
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
	const now = o.now ?? Date.now(), pix = o.pix ?? process.env.PIX_HOME ?? join(homedir(), ".pix"), phi = o.phi ?? phiHome(), live = newest(o, { pix, phi }, now);
	const found = sessions(join(pix, "run"), o.alive ?? isAlive).flatMap(r => {
		const releases = [...behind("pi-x", r.root, live.pix), ...behind("phi", json<Row>(join(phi, "run", `${r.pid}.json`))?.root, live.phi)];
		// Its reload is due and something holds it (a turn, a draft, a job, a question): it moves when that ends.
		if (releases.length && r.held) return [];
		const old = [...(r.pi && live.pi && older(r.pi, live.pi) ? [`Pi ${r.pi}, installed ${live.pi}`] : []), ...releases];
		// Named once for each version it runs: neither a restart nor a newer release makes it news.
		return old.length ? [{ ids: old.map(o => `${r.name || r.pid} ${o.split(",")[0]}`), text: `${r.name || "a session"} (${(o.startedBy ?? parentProgram)(r.pid)}, pid ${r.pid}): ${old.join("; ")}` }] : [];
	});
	const told = kvGet<Told | null>(KEY, null) ?? { ids: [], text: "", run: "" };
	if (!found.length) { if (told.text) kvSet(KEY, { ...told, text: "" }); return {}; }
	const news = found.filter(x => x.ids.some(id => !told.ids.includes(id)));
	if (!news.length) return told.text ? { fail: told.text, run: told.run } : {};
	const next: Told = { ids: [...new Set([...told.ids, ...news.flatMap(x => x.ids)])].slice(-KEEP), run: String(now), text: tellOf(news.map(x => x.text)) };
	kvSet(KEY, next);
	return { fail: next.text, run: next.run };
}
