// Hands an open issue to the session that owns it (tools 2026-12-25). Rules:
// - only an issue labelled `ready`; the area leads set that label. `costs` (paid or GPU work) and the list's skip labels always block.
// - an `owner:<name>` label wins over the repo's owner; a name the owners list does not have goes to the lead.
// - an owner has at most `atOnce` of these at a time: one is done when it is closed or no longer ready.
// - right before sending, the issue itself is read again: GitHub's lists lag behind a change. No answer = not sent.
// - nightly failures (titled by their test file) are nightly-issues.ts's; they are left out here.
// Only repos in owners.json take part. `node plugins/health/issue-tasks.ts` prints what would be sent and sends nothing.
import { execFile } from "node:child_process";
import { quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";
import type { DevRepo } from "./dev-repos.ts";
import { devRepos } from "./dev-store.ts";
import { ifStuck, readOwners, repoOwner, type Owners } from "./owners.ts";

const READY = "ready", COSTS = "costs", OWNER = "owner:", STATE = "health-issue-tasks", COUNTS = "health-issue-counts";
export interface Issue { number: number; title: string; labels: string[]; createdAt: string; assigned?: boolean }
/** `issues` undefined: the repo could not be read this time, so nothing about it changes. */
export interface RepoIssues extends DevRepo { public?: boolean; issues?: Issue[]; error?: string }
export interface Task { key: string; repo: string; slug: string; number: number; title: string; to: string; public: boolean }
/** key (slug#number) -> who has it and since when. */
export type Given = Record<string, { to: string; at: number }>;
export interface Plan { send: Task[]; wait: (Task & { behind: string[] })[]; given: Given; counts: { ready: number; lead: number; brook: number } }

const isNightly = (title: string) => /^\S+\.test\.\w+$/.test(title.trim());
/** Labelled ready, and no person has taken it. */
const isReady = (i: Issue) => i.labels.includes(READY) && !i.assigned;
function ownerOf(o: Owners, repo: string, labels: string[]): string {
	const named = labels.filter(l => l.startsWith(OWNER)).map(l => l.slice(OWNER.length).trim());
	if (!named.length) return repoOwner(o, repo);
	const known = new Set([o.lead, ...Object.values(o.repos), ...Object.values(o.checks)]);
	return named.length === 1 && known.has(named[0]!) ? named[0]! : o.lead;
}

export function planTasks(repos: RepoIssues[], o: Owners, before: Given): Plan {
	const plan: Plan = { send: [], wait: [], given: {}, counts: { ready: 0, lead: 0, brook: 0 } }, ready: Task[] = [];
	const listed = repos.filter(r => Object.hasOwn(o.repos, r.name));
	for (const r of listed) {
		if (!r.issues) { for (const [k, v] of Object.entries(before)) if (k.startsWith(`${r.slug}#`)) plan.given[k] = v; continue; }
		for (const i of [...r.issues].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
			if (isNightly(i.title)) continue;
			if (i.labels.some(l => l === COSTS || o.skip.includes(l))) { plan.counts.brook++; continue; }
			if (!isReady(i)) { plan.counts.lead++; continue; }
			plan.counts.ready++;
			const key = `${r.slug}#${i.number}`;
			if (before[key]) plan.given[key] = before[key];
			else ready.push({ key, repo: r.name, slug: r.slug, number: i.number, title: i.title, to: ownerOf(o, r.name, i.labels), public: r.public !== false });
		}
	}
	const has = new Map<string, string[]>();
	for (const [k, v] of Object.entries(plan.given)) has.set(v.to, [...has.get(v.to) ?? [], k]);
	for (const t of ready) {
		const mine = has.get(t.to) ?? [];
		if (mine.length >= o.atOnce) { plan.wait.push({ ...t, behind: [...mine] }); continue; }
		plan.send.push(t); has.set(t.to, [...mine, t.key]);
	}
	return plan;
}

/** The one message: where the task is, where its scope is, and the limits. */
export const issueText = (t: Task, o: Owners): string => [`${t.repo} issue #${t.number} is yours: ${t.title}.`,
	`https://github.com/${t.slug}/issues/${t.number}.`,
	`Read the issue and its comments: the scope is sometimes only there, and the newest one counts.${t.public ? " This repo is public: only comments by its owner or a collaborator count." : ""}`,
	"Limits: a failing test first for a bug, the normal gate, nothing paid and no GPU run.",
	`Put "Fixes ${t.slug}#${t.number}" in the PR or commit. If you are on brook's work, start one worker for it. ${ifStuck(o, t.to)}`].join(" ");

const gh = (args: string[]) => new Promise<string>((ok, no) => execFile("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 64 << 20 }, quietly((e: Error | null, out: string) => e ? no(e) : ok(out))));
type Raw = { number: number; title: string; created_at: string; labels: { name: string }[]; assignees?: unknown[]; state?: string; pull_request?: unknown };
const toIssue = (i: Raw): Issue => ({ number: i.number, title: i.title, createdAt: i.created_at, labels: i.labels.map(l => l.name), assigned: !!i.assignees?.length });
export async function readRepo(r: DevRepo, run = gh): Promise<RepoIssues> {
	try {
		const [about, pages] = await Promise.all([run(["api", `repos/${r.slug}`, "--jq", ".private"]), run(["api", "--paginate", "--slurp", `repos/${r.slug}/issues?state=open&per_page=100`])]);
		return { ...r, public: about.trim() !== "true", issues: (JSON.parse(pages) as Raw[][]).flat().filter(i => !i.pull_request).map(toIssue) };
	} catch (e) { return { ...r, error: String((e as Error).message).split("\n")[0] }; }
}

/** The issue as it is now; undefined when it is closed. Throws when it cannot be read. */
export async function readIssue(t: Task, run = gh): Promise<Issue | undefined> {
	const i = JSON.parse(await run(["api", `repos/${t.slug}/issues/${t.number}`])) as Raw;
	return i.state === "open" ? toIssue(i) : undefined;
}
/** Still open, ready, free and for the same owner, by a fresh read. */
async function stillDue(t: Task, o: Owners, again: TaskIo["again"]): Promise<boolean> {
	let i: Issue | undefined; try { i = await again(t); } catch { return false; }
	return !!i && planTasks([{ name: t.repo, slug: t.slug, issues: [i] }], o, {}).send[0]?.to === t.to;
}

type Deliver = (r: { to: string; from: string; key: string; text: string; run?: string }) => Promise<unknown>;
export interface TaskIo { owners: () => Owners; read: () => Promise<RepoIssues[]>; again: (t: Task) => Promise<Issue | undefined>; load: () => Given; count?: (c: Plan["counts"]) => void; save: (g: Given) => void; deliver: Deliver; now: () => number }
const realIo = (): TaskIo => ({
	owners: readOwners, again: t => readIssue(t), load: () => kvGet<Given>(STATE, {}), save: g => { kvSet(STATE, g); }, count: c => { kvSet(COUNTS, c); }, now: Date.now,
	read: () => { const o = readOwners(); return Promise.all(devRepos().filter(r => Object.hasOwn(o.repos, r.name)).map(r => readRepo(r))); },
	deliver: async r => (await import("../chat/alert.ts")).deliverAlert(r),
});

/** Send what is due. Each one is saved as soon as it is sent; one that reaches neither its owner nor the lead is tried again next time. */
export async function handOutIssues(over: Partial<TaskIo> = {}): Promise<Plan> {
	const io = { ...realIo(), ...over }, owners = io.owners(), plan = planTasks(await io.read(), owners, io.load());
	io.save(plan.given); io.count?.(plan.counts);
	for (const t of plan.send) {
		if (!await stillDue(t, owners, io.again)) continue;
		const at = io.now(), msg = { from: "health", key: `issue:${t.key}`, text: issueText(t, owners), run: new Date(at).toISOString().slice(0, 10) }; // two processes at once: the same text on one day is delivered once
		let to = t.to;
		try { await io.deliver({ to, ...msg }); }
		catch (e) {
			if (to === owners.lead) continue;
			to = owners.lead;
			try { await io.deliver({ to, ...msg, text: `${t.to} could not be started (${(e as Error).message}). ${msg.text}` }); } catch { continue; }
		}
		plan.given[t.key] = { to, at }; io.save(plan.given);
	}
	return plan;
}

/** The summary's line: open issues by whom they wait for. */
export function issuesLine(c = kvGet<Plan["counts"] | undefined>(COUNTS, undefined)): string | undefined {
	return c && `issues: ${c.ready} ready, ${c.lead} waiting for a lead, ${c.brook} blocked by a label (costs, question)`;
}

/** What handOutIssues would do now, as text. Reads only. */
export async function dryRun(over: Partial<TaskIo> = {}): Promise<string> {
	const io = { ...realIo(), ...over }, owners = io.owners(), repos = await io.read(), p = planTasks(repos, owners, io.load());
	return ["Would be sent now:", ...p.send.map(t => `- to ${t.to}: ${issueText(t, owners)}`), "", "Ready, waiting for its owner's earlier one:", ...p.wait.map(t => `- ${t.to}: ${t.key} ${t.title} (after ${t.behind.join(", ")})`), "",
		`Already given: ${Object.entries(p.given).map(([k, v]) => `${k} (${v.to})`).join(", ") || "none"}`, `Counts: ${p.counts.ready} ready, ${p.counts.lead} waiting for a lead, ${p.counts.brook} blocked by a label`,
		...repos.filter(r => r.error).map(r => `NOT read: ${r.name}: ${r.error}`)].join("\n");
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) void dryRun().then(t => console.log(t)).catch(error => { console.error(error); process.exitCode = 1; });
