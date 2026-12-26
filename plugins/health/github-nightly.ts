// A repo's night on GitHub (brook 2026-12-26): workflow nightly.yml ends with one artifact `nightly` holding nightly.json, made by
// that repo's scripts/nightly.mjs. The health runner reads the newest finished run here, each run once, and keeps the night in kv
// `nightly:<slug>`. Red without a file (`problem`): a run that left no result. `late`: the schedule started nothing for 32 h; a run
// started by hand does not count, it would hide a dead schedule. A gh or network error changes nothing. A repo that never gave such a result has no night: another repo's nightly.yml may be about something else.
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kvGet, kvSet } from "../shared/phidb.ts";
import { quietly } from "../shared/stale.ts";
import type { DevRepo } from "./dev-repos.ts";

// GitHub starts a schedule up to some hours late (4 h on 2026-12-26), so two good nights can be 28 h apart.
const LATE_MS = 32 * 3_600_000, HANDOUTS = 2;
type Result = { sha?: string; at: string; ok: boolean; files: number; breaks: string[]; flaky: string[]; known: { file: string; at?: string }[]; problem: string; seed?: number };
/** `handout`: the breaks to hand out from this night. */
export type GithubNight = Result & { url: string; ms?: number; handout: string[] };
/** `run`: the run last read; `handed`: the breaks handed out and not green since. */
type Saved = { run?: string; night?: GithubNight; handed?: string[]; late?: string };
type Run = { databaseId: number; attempt: number; status: string; conclusion: string; startedAt: string; updatedAt: string; url: string };
type Gh = (args: string[]) => Promise<string>;

const keyOf = (slug: string) => `nightly:${slug.toLowerCase()}`;
const ghRun: Gh = args => new Promise((ok, no) => execFile("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 16 << 20 }, quietly((e: Error | null, out: string) => e ? no(e) : ok(out))));
export const githubNight = (slug: string): GithubNight | undefined => kvGet<Saved>(keyOf(slug), {}).night;
/** What is wrong with the repo's nightly schedule, if anything. */
export const githubLate = (slug: string): string | undefined => kvGet<Saved>(keyOf(slug), {}).late;

const red = (at: string, problem: string): Result => ({ at, ok: false, files: 0, breaks: [], flaky: [], known: [], problem });
function parse(text: string): Result {
	const r = JSON.parse(text) as Result;
	if (Number.isNaN(Date.parse(r.at)) || ![r.breaks, r.flaky, r.known].every(Array.isArray)) throw new Error("not a night's result");
	return { ...r, ok: !r.breaks.length && !r.problem };
}
/** The run's result; undefined when it left none. Throws when GitHub could not be asked. */
async function download(slug: string, run: Run, gh: Gh): Promise<Result | undefined> {
	const dir = mkdtempSync(join(tmpdir(), "phi-nightly-"));
	try {
		try { await gh(["run", "download", String(run.databaseId), "-R", slug, "-n", "nightly", "-D", dir]); }
		catch (e) { if (/no artifact matches|no valid artifacts/.test((e as Error).message)) return undefined; throw e; }
		try { return parse(readFileSync(join(dir, "nightly.json"), "utf8")); }
		catch (e) { return red(run.updatedAt, `nightly.json cannot be read (${(e as Error).message})`); }
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

/** At most 2 breaks a night, none again while it stays red. A night with a problem may have missed a file, so it forgets none. */
function pick(r: Result, before: string[] = []) {
	const still = r.problem ? before : before.filter(f => r.breaks.includes(f) || r.known.some(k => k.file === f));
	const handout = r.breaks.filter(f => !still.includes(f)).slice(0, HANDOUTS);
	return { handout, handed: [...still, ...handout] };
}

async function readRun(slug: string, run: Run, saved: Saved, gh: Gh): Promise<Saved> {
	const id = `${run.databaseId}:${run.attempt}`;
	if (saved.run === id) return saved;
	const found = await download(slug, run, gh);
	if (!found && !saved.night) return { ...saved, run: id };
	const r = found ?? red(run.updatedAt, `the run ended ${run.conclusion} without a result`), { handout, handed } = pick(r, saved.handed);
	return { ...saved, run: id, night: { ...r, url: run.url, ms: Date.parse(run.updatedAt) - Date.parse(run.startedAt), handout }, handed };
}

/** What is wrong with the schedule: it started nothing for 32 h, since its last run or, before its first one, since the workflow was made. */
async function lateness(slug: string, now: number, gh: Gh): Promise<string | undefined> {
	const [last] = JSON.parse(await gh(["run", "list", "-R", slug, "--workflow", "nightly.yml", "-a", "--event", "schedule", "-L", "1", "--json", "startedAt"])) as Pick<Run, "startedAt">[];
	const since = last?.startedAt ?? (await gh(["api", `repos/${slug}/actions/workflows/nightly.yml`, "--jq", ".created_at"])).trim();
	if (now - Date.parse(since) <= LATE_MS) return undefined;
	return last ? `no scheduled nightly run has started since ${since}` : `the nightly schedule has never started a run (workflow made ${since})`;
}

/** Read the repo's newest night and save it. -> the night as it is known now. */
export async function readGithubNight(slug: string, now = Date.now(), gh = ghRun): Promise<GithubNight | undefined> {
	const before = kvGet<Saved>(keyOf(slug), {});
	try {
		const branch = (await gh(["api", `repos/${slug}`, "--jq", ".default_branch"])).trim();
		// -a: GitHub switches a schedule off after 60 quiet days, and gh then leaves the workflow out.
		const runs = JSON.parse(await gh(["run", "list", "-R", slug, "--workflow", "nightly.yml", "-a", "--branch", branch, "-L", "20", "--json", "databaseId,attempt,status,conclusion,startedAt,updatedAt,url"])) as Run[];
		const ended = runs.find(r => r.status === "completed");
		let saved = ended ? await readRun(slug, ended, before, gh) : before;
		if (saved.night) saved = { ...saved, late: await lateness(slug, now, gh) };
		if (JSON.stringify(saved) !== JSON.stringify(before)) kvSet(keyOf(slug), saved);
		return saved.night;
	} catch { return before.night; } // no such workflow, or GitHub cannot be asked now
}
export const readGithubNights = (repos: DevRepo[], now = Date.now()) => Promise.all(repos.map(r => readGithubNight(r.slug, now)));
