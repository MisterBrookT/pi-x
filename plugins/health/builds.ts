// brook 12-21 (root-causes item 3, "a red build is loud"): a PR red, blocked or DIRTY for 15 min, or a release the check
// refused, sends one chat line to the owning session and its lead, once per state change. The scan itself is the base's
// scripts/wait.mjs scanBuilds (one system with `wait.mjs pr`); this side gives it the repos, the stored state (phi.db kv
// build-scan), the latest refusal (kv release-refusal, written by the base's release check) and the routing:
// owner = the session id the PR recorded -> its board name, plus its board parent (the lead); no known owner -> the
// area meta (AREA_META). Delivery is deliverAlert with `run`, so the same state is said once.
import { kvGet, kvSet } from "../shared/phidb.ts";
const HEALTH = "health"; // runner.ts HEALTH; not imported so this loads without the accounts plugin

export type BuildAlert = { repo: string; number?: number; owner?: string; kind: string; text: string; run?: string };
type Refusal = { sha: string; why: string; at: string | number } | null;
export type ScanBuilds = (o: { repos: string[]; previous: unknown; notify: (a: BuildAlert) => Promise<void>; now: number; refusal: Refusal }) => Promise<unknown>;
type Deliver = (r: { to: string; from: string; key: string; text: string; run?: string }) => Promise<unknown>;
/** Session id -> board name and its lead's board name (undefined when unknown). */
export type Route = (session: string) => Promise<{ name?: string; lead?: string }>;

/** The repos scanned: phi and pi-x, slugs from knobs.dev.repos. */
const BUILD_REPOS = ["phi", "pi-x"];
/** A PR with no known owner goes to the meta of the phi area (both repos live there); board name "phi". */
const FALLBACK_META = "tools";
export const STATE = "build-scan", REFUSAL = "release-refusal";
const AT = "build-scan-at", SEEN = "build-refusal-seen";
/** Scans at most this often across processes; a new refusal skips the wait. */
const BUILD_EVERY_MS = 2 * 60_000;

const scanDefault: ScanBuilds = async o => (await import("../../scripts/wait.mjs" as string)).scanBuilds(o);
const deliverDefault: Deliver = async r => (await import("../chat/alert.ts")).deliverAlert(r);
const routeDefault: Route = async session => {
	const { nameOfSession } = await import("../chat/chat.ts");
	const name = nameOfSession(session);
	let lead: string | undefined;
	try {
		const { readFileSync } = await import("node:fs");
		const { remoteDefaultPort, remoteHost, remoteTokenPath } = await import("../core/hub-paths.ts");
		const port = Number(process.env.PHI_REMOTE_PORT) || remoteDefaultPort;
		const res = await fetch(`http://${remoteHost}:${port}/api/groups`, { headers: { authorization: `Bearer ${readFileSync(remoteTokenPath, "utf8").trim()}` }, signal: AbortSignal.timeout(5000) });
		// The board's parent (hub groups.ts BoardSession.parent: brook's link, else the session's own PHI parent).
		const parent = (((await res.json()) as { sessions?: { id: string; parent?: string }[] }).sessions ?? []).find(s => s.id === session)?.parent;
		if (parent) lead = nameOfSession(parent);
	} catch { /* hub down: the owner alone */ }
	return { name, lead };
};

/** Who opened the PR, from the bash call that opened it: `gh pr create` prints the URL. agent-config/bin/pr records only when used;
 * workers and leads also run plain `gh pr create` (phi#183, #184 on 12-21: "no owner recorded"), so health records it
 * here, on every session's tool_result. A subagent child records its parent (the lead): the worker ends with its turn,
 * and its board name would be gone when the build turns red. The first record stays (scripts/build-alert.mjs key). */
export function recordPrOwner(e: { toolName?: string; input?: Record<string, unknown>; content?: { type: string; text?: string }[]; isError?: boolean }, session?: string, parent?: string): void {
	const who = parent || session;
	if (!who || e.toolName !== "bash" || e.isError || !/(?:^|[;&|]\s*)(?:\S+\/)?gh\s+pr\s+create\b|(?:^|[;&|]\s*)(?:\S+\/)?agent-config\/bin\/pr(?:\s|$)/.test(String(e.input?.command ?? ""))) return;
	const text = (e.content ?? []).map(c => c.text ?? "").join("\n");
	for (const m of text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\b/g)) {
		const key = `pr-owner:${m[1].toLowerCase()}#${m[2]}`;
		const had = kvGet<string | undefined>(key, undefined);
		if (!had || (parent && had === session)) kvSet(key, who); // agent-config/bin/pr wrote the worker's own id: the lead takes it
	}
}

async function slugs(): Promise<string[]> {
	const { devRepos } = await import("./dev-store.ts");
	return devRepos().filter(r => BUILD_REPOS.includes(r.name)).map(r => r.slug);
}

/** Who hears an alert: owner + lead, else the area meta. Deduplicated. */
export async function recipients(a: BuildAlert, route: Route): Promise<string[]> {
	let to: string[] = [];
	if (a.owner) { try { const r = await route(a.owner); to = [r.name, r.lead].filter((x): x is string => !!x); } catch { /* unknown */ } }
	if (!to.length) to = [FALLBACK_META];
	return [...new Set(to)];
}

export function makeNotify(deliver: Deliver, route: Route): (a: BuildAlert) => Promise<void> {
	return async a => {
		const key = `build:${a.repo}${a.number ? `#${a.number}` : ""}:${a.kind}`;
		const text = `${a.text}${a.owner ? "" : " (no owner recorded)"}`.replace(/\s+/g, " ").trim(), failed: unknown[] = [];
		for (const to of await recipients(a, route)) {
			try { await deliver({ to, from: HEALTH, key, text, ...(a.run ? { run: a.run } : {}) }); } catch (e) { failed.push(e); }
		}
		// A failed delivery throws so scanBuilds keeps the state unsent and tries again next tick (deliverAlert dedups the rest).
		if (failed.length) throw failed[0];
	};
}

/** One build scan, at most every BUILD_EVERY_MS, at once when kv release-refusal changed. Returns whether it scanned. */
export async function buildsRun(o: { now?: number; scan?: ScanBuilds; deliver?: Deliver; route?: Route; repos?: string[]; everyMs?: number } = {}): Promise<boolean> {
	const now = o.now ?? Date.now(), refusal = kvGet<Refusal>(REFUSAL, null) ?? null;
	const mark = refusal ? `${refusal.sha}@${refusal.at}` : "", fresh = mark !== kvGet(SEEN, "");
	if (!fresh && now - (Number(kvGet(AT, 0)) || 0) < (o.everyMs ?? BUILD_EVERY_MS)) return false;
	kvSet(AT, now);
	const state = await (o.scan ?? scanDefault)({
		repos: o.repos ?? await slugs(), previous: kvGet(STATE, undefined), now, refusal,
		notify: makeNotify(o.deliver ?? deliverDefault, o.route ?? routeDefault),
	});
	kvSet(STATE, state ?? null);
	kvSet(SEEN, mark);
	return true;
}
