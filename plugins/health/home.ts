// /health home (brook 12-19: one home with subviews, replacing /pulse): the summary, dev, <repo>, agents, mac, and the
// rhythm report (the old /health [days]). Each view is sections (view.ts), shared by the terminal and the phone page.
import { columns, parseArgs, render, sessionLines } from "./time-report.ts";
import { indexAll, rowsSince } from "./time-store.ts";
import { devRepos, devSections, devSummary, readDev, repoSections, type DevCache } from "./dev.ts";
import { macSections, macSummary, readMac, type MacSample } from "./mac.ts";
import { reportText } from "./report.ts";
import { renderUsage, usageRows } from "../core/usage.ts";
import type { Section } from "./view.ts";
import { execFileSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { basename, join } from "node:path";

const DAY = 86400_000;
export const VIEWS = ["dev", "agents", "mac", "rhythm"] as const;
export type Sources = { dev: () => DevCache | undefined; mac: () => MacSample; agents: (args: string, now: number) => string[]; sessions: (now: number) => string[]; cores: number; host?: () => { running?: string; live?: string } };
const agentsLines = (args: string, now: number) => {
	const o = parseArgs(args), from = Math.min(columns(o.span, now)[0]!, now - DAY);
	indexAll(undefined, from); // only files touched in range; the first full index runs as a background job
	return render(rowsSince(from, o.repo), o, now);
};
/** The summary's session lines, from the index as it is (the health runner indexes the last day every ~10 min). */
const sessions24 = (now: number): string[] => sessionLines(rowsSince(now - DAY), { span: "month", repo: "" }, now);
export const indexDay = () => indexAll(undefined, Date.now() - DAY);
/** The terminal host's release (from its command line in ps) and the live release (~/.phi/live): they differ until the host swaps
 *  itself out at a moment with no tab open (brook 12-20: it ran an old build for half an hour unseen). */
export function readHost(): { running?: string; live?: string } {
	const rel = (s: string) => /releases\/([^/]+)\//.exec(s)?.[1];
	let ps = ""; try { ps = execFileSync("ps", ["-axo", "command="], { encoding: "utf8", timeout: 3000 }); } catch {}
	const line = ps.split("\n").find(l => /plugins\/remote\/hub\/term-host\.ts/.test(l)) ?? "";
	let live: string | undefined; try { live = basename(readlinkSync(join(homedir(), ".phi", "live"))); } catch {}
	return { running: rel(line), live };
}
export const realSources = (): Sources => ({ dev: readDev, mac: readMac, agents: agentsLines, sessions: sessions24, cores: cpus().length, host: readHost });
/** One line only when the terminal host runs an older build than live. */
export function hostLine(h: { running?: string; live?: string } | undefined): { red: boolean; text: string } | undefined {
	return h?.running && h.live && h.running !== h.live ? { red: true, text: `terminal host: on ${h.running}, live is ${h.live} (swaps when no tab is open)` } : undefined;
}

/** The agents line for the summary: sessions under 60% agent time in the last 24 h. */
function agentsSummary(lines: string[]): { red: boolean; text: string } {
	const rows = lines.slice(2).filter(l => l.length > 30), slow = rows.filter(l => !/\sok$/.test(l));
	return { red: false, text: rows.length ? `agents: ${rows.length} sessions in 24 h, ${slow.length} under 60% agent time${slow[0] ? ` (worst: ${slow[0].slice(0, 16).trim()})` : ""}` : "agents: no session with 5 min of work in 24 h" };
}

/** `/health [view] [args]` -> sections. */
export function view(args: string, src: Sources = realSources(), now = Date.now()): Section[] {
	const [w = "", ...rest] = String(args ?? "").trim().split(/\s+/), more = rest.join(" ");
	const safe = (f: () => Section[]): Section[] => { try { return f(); } catch (e) { return [{ title: "Error", red: true, lines: [String((e as Error)?.message ?? e)] }]; } };
	if (w === "dev") return safe(() => devSections(src.dev(), now));
	if (w === "mac") return safe(() => macSections(src.mac(), src.cores));
	if (w === "agents") return safe(() => [{ title: "Agents", lines: more === "usage" ? renderUsage(usageRows()).split("\n") : src.agents(more, now) }]);
	if (w === "rhythm") return safe(() => [{ title: "Rhythm", lines: reportText(Math.min(90, Math.max(1, parseInt(more, 10) || 14)), now).split("\n") }]);
	if (w && devRepos().some(r => r.name.toLowerCase() === w.toLowerCase())) return safe(() => repoSections(w, src.dev(), now));
	if (w) return [{ title: `Unknown view ${w}`, lines: [usage()] }];
	const parts = [
		(() => { try { return devSummary(src.dev(), now); } catch (e) { return { red: true, text: `dev: failed (${(e as Error).message})` }; } })(),
		(() => { try { return agentsSummary(src.sessions(now)); } catch (e) { return { red: false, text: `agents: failed (${(e as Error).message})` }; } })(),
		(() => { try { return macSummary(src.mac(), src.cores); } catch (e) { return { red: true, text: `mac: failed (${(e as Error).message})` }; } })(),
		(() => { try { return hostLine(src.host?.()); } catch { return undefined; } })(),
	].filter((p): p is { red: boolean; text: string } => !!p).sort((a, b) => Number(b.red) - Number(a.red));
	return [{ title: "Health", lines: [...parts.map(p => `${p.red ? "✗" : "-"} ${p.text}`), "", usage()] }];
}
export const usage = () => `/health dev | /health <repo> (${devRepos().map(r => r.name).join(", ")}) | /health agents [week|day] [repo] | /health mac | /health rhythm [days]`;
