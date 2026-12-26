// The saved /health views (brook 2026-12-25: "read from a log within 5 s"). A background worker (child.ts `views`) works out every
// view and saves it with its time in phi.db's log; the terminal, the page and scripts/health.mjs only read the last entry.
import { DEV_REPOS, repoNames } from "./dev-repos.ts";
import { devRepos } from "./dev-store.ts";
import { agentsTexts, realSources, usage, view, type HealthParts } from "./home.ts";
import { reportTexts } from "./report.ts";
import { parseArgs, type Span } from "./time-report.ts";
import type { Section } from "./view.ts";
import { kvGet, kvSet, logAdd, logRead, writable } from "../shared/phidb.ts";

const KEEP = 3, HOUR = 3_600_000, SPANS: Span[] = ["month", "week", "day"], RHYTHM_DAYS = [7, 14, 30, 90];
const kind = (name: string) => `health-view/${name}`;
const agentsName = (span: string, repo: string) => `agents ${span} ${repo.toLowerCase()}`.trim();
type Entry = { at: number; data: Section[] };
const last = (name: string): Entry | undefined => logRead<Section[]>(kind(name)).at(-1);
/** When the summary was last saved; 0 = never. */
export const savedAt = () => last("")?.at ?? 0;

export function save(name: string, sections: Section[], at = Date.now()): void {
	logAdd(kind(name), sections, at);
	writable().prepare("DELETE FROM log WHERE kind=? AND id NOT IN (SELECT id FROM log WHERE kind=? ORDER BY id DESC LIMIT ?)").run(kind(name), kind(name), KEEP);
}

const two = (n: number) => String(n).padStart(2, "0");
function asOf(at: number, now: number): string {
	const d = new Date(at), day = d.toDateString() === new Date(now).toDateString() ? "" : `${two(d.getMonth() + 1)}-${two(d.getDate())} `;
	return `as of ${day}${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The saved name for what was asked, or the lines that say what can be asked. */
function nameOf(args: string): { name: string } | { title: string; lines: string[] } {
	const [w = "", ...rest] = args.trim().split(/\s+/), more = rest.join(" "), repos = devRepos().map(r => r.name);
	/** The listed repo that was asked for, by any of its names: "pi-x" is pix. */
	const listed = (name: string) => repos.find(r => repoNames(r.toLowerCase()).includes(name.toLowerCase()));
	if (w === "" || w === "dev" || w === "mac") return { name: w };
	if (w === "agents") {
		if (more === "usage") return { name: "agents usage" };
		const o = parseArgs(more);
		if (o.repo && !listed(o.repo)) return { title: "Agents", lines: [`No numbers are kept for ${o.repo}. Repos: ${repos.join(", ")}`] };
		return { name: agentsName(o.span, listed(o.repo) ?? "") };
	}
	if (w === "rhythm") {
		const n = more ? Number(more) : 14;
		return RHYTHM_DAYS.includes(n) ? { name: `rhythm ${n}` } : { title: "Rhythm", lines: [`No numbers are kept for ${more}. Days: ${RHYTHM_DAYS.join(", ")}`] };
	}
	const repo = listed(w);
	if (repo) return { name: `repo ${repo.toLowerCase()}` };
	return { title: `Unknown view ${w}`, lines: [usage(devRepos())] };
}

/** `/health [view] [args]` -> the last saved sections, with their time. Never works anything out. */
export function savedView(args: string, now = Date.now()): Section[] {
	const n = nameOf(String(args ?? ""));
	if ("title" in n) return [n];
	const e = last(n.name);
	if (!e) return [{ title: "Health", lines: ["First numbers are being collected."] }];
	return e.data.map((s, i) => i ? s : { ...s, title: `${s.title}, ${asOf(e.at, now)}` });
}

/** Work out and save every view: the quick ones each time, agents and rhythm once an hour, one after the other. */
export function collect(parts: HealthParts): void {
	const src = realSources(parts), repos = (parts.repos?.() ?? DEV_REPOS).map(r => r.name), failed: string[] = [];
	for (const v of ["", "dev", "mac", "agents usage"]) save(v, view(v, src));
	for (const r of repos) save(`repo ${r.toLowerCase()}`, view(r, src));
	hourly("agents", failed, now => {
		const asked = SPANS.flatMap(span => ["", ...repos].map(repo => ({ span, repo })));
		agentsTexts(asked, now).forEach((lines, i) => save(agentsName(asked[i]!.span, asked[i]!.repo), [{ title: "Agents", lines }], now));
	});
	hourly("rhythm", failed, now => reportTexts(RHYTHM_DAYS, now).forEach((lines, i) => save(`rhythm ${RHYTHM_DAYS[i]}`, [{ title: "Rhythm", lines }], now)));
	if (failed.length) throw new Error(failed.join("; "));
}
/** At most one try an hour, also when it fails or is killed; the last good numbers stay, with their time. */
function hourly(name: string, failed: string[], work: (now: number) => void): void {
	const key = `health-view-tried/${name}`, now = Date.now();
	if (now - kvGet<number>(key, 0) < HOUR - 5 * 60_000) return;
	kvSet(key, now);
	try { work(now); } catch (e) { failed.push(`${name}: ${String((e as Error).message ?? e).split("\n")[0]}`); }
}
