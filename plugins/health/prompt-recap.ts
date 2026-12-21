import { execFileSync } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { backgroundState, type JobInfo } from "../core/background-state.ts";
import { kvGet } from "../core/phidb.ts";
import { board } from "../chat/chat.ts";
import { listItems } from "../foryou/items.ts";
import { readHost } from "./home.ts";
import { readDev, type DevCache, type Run } from "./dev.ts";
import { ago, dur } from "./view.ts";

const STALE_MS = 30 * 60_000;
const WINDOW_MS = 24 * 60 * 60_000;

type JobRow = Pick<JobInfo, "id" | "label" | "state" | "started">;
type SessionRow = { name: string; status?: string; doing?: string };
type ReleaseRow = { running?: string; live?: string };
export type PromptRecapSources = {
	jobs: () => JobRow[];
	sessions: () => SessionRow[];
	dev: () => DevCache | undefined;
	release: () => ReleaseRow;
	blockers: () => string[];
	completed: () => string[];
};

const safe = <T>(read: () => T, fallback: T): T => { try { return read(); } catch { return fallback; } };
const line = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim();
const cacheTitle = (cache: DevCache | undefined, now: number) => {
	if (!cache) return "unavailable from local state";
	const age = now - cache.at, state = age > STALE_MS ? "stale, cache" : "cache";
	return `${state} ${ago(cache.at, now)}`;
};
const latestRun = (runs: Run[]) => [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];

function jobLines(rows: JobRow[], now: number): string[] {
	if (!rows.length) return ["No running jobs reported"];
	return rows.map(j => `${line(j.label) || `job ${line(j.id)}`} (${j.state}, ${ago(j.started, now)})`);
}
function sessionLines(rows: SessionRow[]): string[] {
	if (!rows.length) return ["No tracked sessions reported"];
	return rows.map(s => `${line(s.name) || "unnamed"} (${line(s.status) || "unknown"}${s.doing ? `, ${line(s.doing)}` : ""})`);
}
function devLines(cache: DevCache | undefined): string[] {
	if (!cache) return ["No cached PR or CI rows"];
	const rows: string[] = [];
	for (const [repo, data] of Object.entries(cache.repos)) {
		for (const pr of data.prs.filter(p => p.state === "OPEN")) rows.push(`${repo} #${pr.number} ${line(pr.title)}`);
		const run = latestRun(data.runs);
		if (run) rows.push(`${repo} CI: ${run.status === "completed" ? line(run.conclusion) || "unknown" : line(run.status) || "unknown"}`);
	}
	return rows.length ? rows : ["No cached PR or CI rows"];
}
function releaseLines(release: ReleaseRow): string[] {
	return [`candidate: ${line(release.running) || "unavailable from local state"}`, `live: ${line(release.live) || "unavailable from local state"}`];
}

/** Render a read-only recap from injected local/cache sources. It never fetches, writes or mutates state. */
export function promptRecap(sources: PromptRecapSources, now = Date.now()): string {
	const cache = safe(sources.dev, undefined), blockers = safe(sources.blockers, []), completed = safe(sources.completed, []);
	return [
		"Prompt recap (today; local state only)",
		"",
		"Active jobs (current session)", ...jobLines(safe(sources.jobs, []), now),
		"",
		"Tracked sessions", ...sessionLines(safe(sources.sessions, [])),
		"",
		`Open PRs / CI (${cacheTitle(cache, now)})`, ...devLines(cache),
		"",
		"Release candidate / live", ...releaseLines(safe(sources.release, {})),
		"",
		"Blockers", ...(blockers.length ? blockers.map(line).filter(Boolean) : ["No blockers reported"]),
		"",
		"Completed today (local git evidence)", ...(completed.length ? completed.map(line).filter(Boolean) : ["No completed work in the local git window"]),
	].join("\n");
}

function localCompleted(cwd: string, now: number): string[] {
	try {
		const since = new Date(now - WINDOW_MS).toISOString();
		return execFileSync("git", ["-C", cwd, "log", `--since=${since}`, "--no-decorate", "--pretty=format:%h %s", "-20"], { encoding: "utf8", timeout: 3000 })
			.split("\n").map(line).filter(Boolean);
	} catch { return []; }
}
function localBlockers(): string[] {
	const out = listItems().map(i => i.text);
	const fetchFails = Number(kvGet("release-fetch-fails", "0")) || 0;
	if (fetchFails) out.push(`release: git fetch failed ${fetchFails} times in a row`);
	const deploy = kvGet<{ sha?: string; tries?: number } | string>("relay-deploy-failed", "");
	if (deploy) out.push(`release: relay deploy failed${typeof deploy === "object" && deploy.sha ? ` for ${deploy.sha}` : ""}`);
	const upgrade = kvGet<{ sha?: string; why?: string } | string>("release-upgrade-broken", "");
	if (upgrade) out.push(`release: upgrade check broken${typeof upgrade === "object" && upgrade.why ? ` (${upgrade.why})` : ""}`);
	return [...new Set(out.map(line).filter(Boolean))];
}

/** Build the real local-only sources used by `/prompt-recap`. */
export function realPromptRecapSources(pi: Pick<ExtensionAPI, "events">, cwd: string): PromptRecapSources {
	return {
		jobs: () => (backgroundState(pi).jobs ?? []).filter(j => j.state === "running"),
		sessions: () => board().map(s => ({ name: s.name, status: s.status, doing: s.doing })),
		dev: readDev,
		release: readHost,
		blockers: localBlockers,
		completed: () => localCompleted(cwd, Date.now()),
	};
}
