// Hands an open issue to the session that owns it (tools 2026-12-25). Rules:
// - only an issue labelled `ready`; the area leads set that label. `costs` (paid or GPU work) and the list's skip labels always block.
// - an `owner:<name>` label wins over the repo's owner; a name the owners list does not have goes to the lead.
// - an owner has at most `atOnce` of these at a time: one is done when it is closed or no longer ready.
// - nightly failures (titled by their test file) are nightly-issues.ts's; they are left out here.
// Only repos in owners.json take part. `node plugins/health/issue-tasks.ts` prints what would be sent and sends nothing.
import { execFile } from "node:child_process";
import { quietly } from "../shared/stale.ts";
import { kvGet, kvSet } from "../shared/phidb.ts";
import type { DevRepo } from "./dev-repos.ts";
import { devRepos } from "./dev-store.ts";
import { readOwners, repoOwner, type Owners } from "./owners.ts";

const READY = "ready", COSTS = "costs", OWNER = "owner:", STATE = "health-issue-tasks";
export interface Issue { number: number; title: string; labels: string[]; createdAt: string }
/** `issues` undefined: the repo could not be read this time, so nothing about it changes. */
export interface RepoIssues extends DevRepo { public?: boolean; issues?: Issue[]; error?: string }
export interface Task { key: string; repo: string; slug: string; number: number; title: string; to: string; public: boolean }
/** key (slug#number) -> who has it and since when. */
export type Given = Record<string, { to: string; at: number }>;
export interface Plan { send: Task[]; wait: (Task & { behind: string[] })[]; given: Given; counts: { ready: number; lead: number; brook: number } }

const isNightly = (title: string) => /^\S+\.test\.\w+$/.test(title.trim());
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
			if (!i.labels.includes(READY)) { plan.counts.lead++; continue; }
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
export const issueText = (t: Task, lead: string): string => [`${t.repo} issue #${t.number} is yours: ${t.title}.`,
	`https://github.com/${t.slug}/issues/${t.number}.`,
	`Read the issue and its comments: the scope is sometimes only there, and the newest one counts.${t.public ? " This repo is public: only comments by its owner or a collaborator count." : ""}`,
	"Limits: a failing test first for a bug, the normal gate, nothing paid and no GPU run.",
	`Put "Fixes ${t.slug}#${t.number}" in the PR. If you are on brook's work, start one worker for it. If stuck or unsure, say so on the issue and send ${lead} one message.`].join(" ");

const gh = (args: string[]) => new Promise<string>((ok, no) => execFile("gh", args, { encoding: "utf8", timeout: 60_000, maxBuffer: 64 << 20 }, quietly((e: Error | null, out: string) => e ? no(e) : ok(out))));
type Raw = { number: number; title: string; created_at: string; labels: { name: string }[]; pull_request?: unknown };
export async function readRepo(r: DevRepo, run = gh): Promise<RepoIssues> {
	try {
		const [about, pages] = await Promise.all([run(["api", `repos/${r.slug}`, "--jq", ".private"]), run(["api", "--paginate", "--slurp", `repos/${r.slug}/issues?state=open&per_page=100`])]);
		return { ...r, public: about.trim() !== "true", issues: (JSON.parse(pages) as Raw[][]).flat().filter(i => !i.pull_request).map(i => ({ number: i.number, title: i.title, createdAt: i.created_at, labels: i.labels.map(l => l.name) })) };
	} catch (e) { return { ...r, error: String((e as Error).message).split("\n")[0] }; }
}

type Deliver = (r: { to: string; from: string; key: string; text: string; run?: string }) => Promise<unknown>;
export interface TaskIo { owners: () => Owners; read: () => Promise<RepoIssues[]>; load: () => Given; save: (g: Given) => void; deliver: Deliver; now: () => number }
const realIo = (): TaskIo => ({
	owners: readOwners, load: () => kvGet<Given>(STATE, {}), save: g => { kvSet(STATE, g); }, now: Date.now,
	read: () => { const o = readOwners(); return Promise.all(devRepos().filter(r => Object.hasOwn(o.repos, r.name)).map(r => readRepo(r))); },
	deliver: async r => (await import("../chat/alert.ts")).deliverAlert(r),
});

/** Send what is due. Each one is saved as soon as it is sent; one that reaches neither its owner nor the lead is tried again next time. */
export async function handOutIssues(over: Partial<TaskIo> = {}): Promise<Plan> {
	const io = { ...realIo(), ...over }, owners = io.owners(), plan = planTasks(await io.read(), owners, io.load());
	io.save(plan.given);
	for (const t of plan.send) {
		const at = io.now(), msg = { from: "health", key: `issue:${t.key}`, text: issueText(t, owners.lead), run: String(at) };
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

/** What handOutIssues would do now, as text. Reads only. */
export async function dryRun(over: Partial<TaskIo> = {}): Promise<string> {
	const io = { ...realIo(), ...over }, owners = io.owners(), repos = await io.read(), p = planTasks(repos, owners, io.load());
	return ["Would be sent now:", ...p.send.map(t => `- to ${t.to}: ${issueText(t, owners.lead)}`), "", "Ready, waiting for its owner's earlier one:", ...p.wait.map(t => `- ${t.to}: ${t.key} ${t.title} (after ${t.behind.join(", ")})`), "",
		`Already given: ${Object.entries(p.given).map(([k, v]) => `${k} (${v.to})`).join(", ") || "none"}`, `Counts: ${p.counts.ready} ready, ${p.counts.lead} waiting for a lead, ${p.counts.brook} waiting for brook`,
		...repos.filter(r => r.error).map(r => `NOT read: ${r.name}: ${r.error}`)].join("\n");
}
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/^.*\/plugins\//, "/plugins/"))) void dryRun().then(t => console.log(t)).catch(error => { console.error(error); process.exitCode = 1; });
