// /health home (brook 12-19: one home with subviews, replacing /pulse): the summary, dev, <repo>, agents, mac, and the
// rhythm report (the old /health [days]). Each view is sections (view.ts), shared by the terminal and the phone page.
import { columns, parseArgs, render, sessionLines, type Opts } from "./time-report.ts";
import { indexAll, rowsSince } from "./time-store.ts";
import { devSections, devSummary, repoSections, type DevCache } from "./dev.ts";
import { DEV_REPOS, type DevRepo, repoNames } from "./dev-repos.ts";
import { macSections, macSummary, readMac, type MacSample, type ProcUsage } from "./mac.ts";
import { reportText } from "./report.ts";
import type { Section } from "./view.ts";
import { claudeCodeVersion } from "../phi-anthropic/fingerprint.ts";
import { execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { basename, join } from "node:path";
import { userPhi } from "../shared/phi-home.ts";

const DAY = 86400_000;
export const VIEWS = ["dev", "agents", "mac", "rhythm"] as const;
/** What the Phi app adds to /health: the dev cache the runner fills, the configured repos, the per-session CPU rows, slash-command counts. */
export type HealthParts = { dev?: () => DevCache | undefined; repos?: () => DevRepo[]; procUsage?: ProcUsage; usage?: () => string; owners?: () => string | undefined; issues?: () => string | undefined };
export type Sources = { dev: () => DevCache | undefined; mac: () => MacSample; repos?: () => DevRepo[]; usage?: () => string; owners?: () => string | undefined; issues?: () => string | undefined; agents: (args: string, now: number) => string[]; sessions: (now: number) => string[]; cores: number; host?: () => { running?: string; live?: string }; claude?: () => ClaudeVersions };
type ClaudeVersions = { installed?: string; sent: string };
const agentsLines = (args: string, now: number) => {
	const o = parseArgs(args);
	return agentsTexts([o], now)[0]!;
};
/** The agents text for each of `asked`, from one read of the calls (it is the slow part). */
export function agentsTexts(asked: Opts[], now: number): string[][] {
	const from = Math.min(now - DAY, ...asked.map(o => columns(o.span, now)[0]!));
	let missing: string[] = [];
	try { indexAll(undefined, from); } catch (e) { missing = ["", `Incomplete: ${(e as Error).message}`]; } // only files touched in range
	const rows = rowsSince(from);
	return asked.map(o => [...render(rows.filter(r => repoNames(o.repo.toLowerCase()).some(n => r.cwd.toLowerCase().includes(n))), o, now), ...missing]);
}
/** The summary's session lines, from the index as it is (the health runner indexes the last day every ~10 min). */
const sessions24 = (now: number): string[] => sessionLines(rowsSince(now - DAY), { span: "month", repo: "" }, now);
/** The terminal host's release (from its command line in ps) and the live release (~/.phi/live): they differ until the host swaps
 *  itself out at a moment with no tab open (brook 12-20: it ran an old build for half an hour unseen). */
function readHost(): { running?: string; live?: string } {
	const rel = (s: string) => /releases\/([^/]+)\//.exec(s)?.[1];
	let ps = ""; try { ps = execFileSync("ps", ["-axo", "command="], { encoding: "utf8", timeout: 3000 }); } catch {}
	const line = ps.split("\n").find(l => /plugins\/remote\/hub\/term-host\.ts/.test(l)) ?? "";
	let live: string | undefined; try { live = basename(readlinkSync(join(userPhi(), "live"))); } catch {}
	return { running: rel(line), live };
}
/** The installed `claude` (none on PATH or no answer: undefined) and the Claude Code version phi-anthropic names in its requests. */
function readClaude(): ClaudeVersions {
	let out = ""; try { out = execFileSync("claude", ["--version"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }); } catch {}
	return { installed: /\d+\.\d+\.\d+/.exec(out)?.[0], sent: claudeCodeVersion };
}
export const realSources = (p: HealthParts = {}): Sources => ({ dev: p.dev ?? (() => undefined), mac: () => readMac(p.procUsage), repos: p.repos, usage: p.usage, owners: p.owners, issues: p.issues, agents: agentsLines, sessions: sessions24, cores: cpus().length, host: readHost, claude: readClaude });
const NO_DEV = "No dev data: it is filled by the Phi app's health runner (GitHub CI and PR rows cached in phi.db); plain Pi does not run it.";
const NO_USAGE = "Slash-command usage counts are the Phi app's (phi.db); plain Pi does not count them.";
/** One line only when the terminal host runs an older build than live. */
export function hostLine(h: { running?: string; live?: string } | undefined): { red: boolean; text: string } | undefined {
	return h?.running && h.live && h.running !== h.live ? { red: true, text: `terminal host: on ${h.running}, live is ${h.live} (swaps when no tab is open)` } : undefined;
}

/** One line only when phi-anthropic names an older Claude Code than the installed one (brook 11-12: Fable 5.2 answered 400 to 2.1.280). */
export function claudeLine(v: ClaudeVersions | undefined): { red: boolean; text: string } | undefined {
	if (!v?.installed || v.installed.localeCompare(v.sent, "en", { numeric: true }) <= 0) return undefined;
	return { red: true, text: `claude is ${v.installed}, phi-anthropic says ${v.sent}: requests may fail with 400 claude_code_version_too_old; raise claudeCodeVersion in plugins/phi-anthropic/fingerprint.ts` };
}

/** The agents line for the summary: sessions under 60% agent time in the last 24 h. */
function agentsSummary(lines: string[]): { red: boolean; text: string } {
	const rows = lines.slice(2).filter(l => l.length > 30), slow = rows.filter(l => !/\sok$/.test(l));
	return { red: false, text: rows.length ? `agents: ${rows.length} sessions in 24 h, ${slow.length} under 60% agent time${slow[0] ? ` (worst: ${slow[0].slice(0, 16).trim()})` : ""}` : "agents: no session with 5 min of work in 24 h" };
}

/** `/health [view] [args]` -> sections. */
export function view(args: string, src: Sources = realSources(), now = Date.now()): Section[] {
	const devRepos = () => src.repos?.() ?? DEV_REPOS;
	const [w = "", ...rest] = String(args ?? "").trim().split(/\s+/), more = rest.join(" ");
	const safe = (f: () => Section[]): Section[] => { try { return f(); } catch (e) { return [{ title: "Error", red: true, lines: [String((e as Error)?.message ?? e)] }]; } };
	if (w === "dev") return safe(() => devSections(src.dev(), now, devRepos(), src.repos || src.dev() ? undefined : NO_DEV));
	if (w === "mac") return safe(() => macSections(src.mac(), src.cores));
	if (w === "agents") return safe(() => [{ title: "Agents", lines: more === "usage" ? (src.usage?.() ?? NO_USAGE).split("\n") : src.agents(more, now) }]);
	if (w === "rhythm") return safe(() => [{ title: "Rhythm", lines: reportText(Math.min(90, Math.max(1, parseInt(more, 10) || 14)), now).split("\n") }]);
	if (w && devRepos().some(r => r.name.toLowerCase() === w.toLowerCase())) return safe(() => repoSections(w, src.dev(), now, devRepos()));
	if (w) return [{ title: `Unknown view ${w}`, lines: [usage(devRepos())] }];
	const parts = [
		(() => { try { return devSummary(src.dev(), now, devRepos()); } catch (e) { return { red: true, text: `dev: failed (${(e as Error).message})` }; } })(),
		(() => { try { return agentsSummary(src.sessions(now)); } catch (e) { return { red: false, text: `agents: failed (${(e as Error).message})` }; } })(),
		(() => { try { return macSummary(src.mac(), src.cores); } catch (e) { return { red: true, text: `mac: failed (${(e as Error).message})` }; } })(),
		(() => { const text = src.owners?.(); return text ? { red: true, text } : undefined; })(),
		(() => { const text = src.issues?.(); return text ? { red: false, text } : undefined; })(),
		(() => { try { return hostLine(src.host?.()); } catch { return undefined; } })(),
		(() => { try { return claudeLine(src.claude?.()); } catch { return undefined; } })(),
	].filter((p): p is { red: boolean; text: string } => !!p).sort((a, b) => Number(b.red) - Number(a.red));
	return [{ title: "Health", lines: [...parts.map(p => `${p.red ? "✗" : "-"} ${p.text}`), "", usage(devRepos())] }];
}
export const usage = (repos: DevRepo[] = DEV_REPOS) => `/health dev | /health <repo> (${repos.map(r => r.name).join(", ")}) | /health agents [week|day] [repo] | /health mac | /health rhythm [days]`;
