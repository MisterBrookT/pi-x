// Issue #195 (brook, plan step 4: "the two repos should be in the newest version, instead of disagreeing with each other all
// the time"; "every merge to phi main opens a pin-bump pull request here, auto-merged when green; the bump writes the full
// 40-character sha and the lockfile; nothing private in public phi"). Dependabot and Renovate do not track a git-commit
// dependency, and a workflow in public phi would name this repo, so the Mac's health runner does it: each tick compares every
// released package's phi pin (config release.packages) with phi main. The PR is scripts/nightly.mjs autoMergePr (auto-merge
// squash). The nightly helper serializes both triggers on the package's current pin, not the proposed target.
// Rules: pin equals phi main -> nothing; a bump PR is open for the package -> nothing (one open bump per package); this sha
// was already opened once (kv `pin-bump`; a PR closed unmerged stays closed) -> nothing. A bump that breaks a check stays
// open; builds.ts alerts a red PR. A failure is logged (kind health) and tried again at the next tick.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Pkg = { name: string; repo: string };
type Opened = Record<string, { from?: string; sha: string; url: string }>;
export type AutoMerge = (o: { branch: string; title: string; files: string[]; run: (cmd: string, a: string[]) => string; copy: (f: string, wt: string) => void }) => string;
export type PinIo = {
	packages: () => Pkg[];
	/** The package's package.json at its main. */
	manifest: (p: Pkg) => Promise<string>;
	/** phi main's full sha at this git url. */
	phiMain: (url: string) => Promise<string | undefined>;
	/** Urls of the package's open pull requests that move its pin. */
	openBumps: (p: Pkg) => Promise<string[]>;
	/** Open the auto-merge bump PR. -> its url. */
	bump: (p: Pkg, sha: string) => Promise<string>;
	opened: () => Opened; save: (s: Opened) => void;
	log: (m: string) => void;
};
export type Did = "bumped" | "same" | "open" | "tried" | "none" | "failed";
export const BUMP_BRANCH = "nightly/base-";
const FULL = /^[0-9a-f]{40}$/;

/** The phi dependency of a package.json: its git url and pinned sha (undefined when it has none). */
export function phiDep(text: string): { url: string; sha: string } | undefined {
	const pkg = JSON.parse(text) as { phi?: { base?: string }; dependencies?: Record<string, string> };
	const spec = pkg.phi?.base ?? Object.values(pkg.dependencies ?? {}).find(v => /\/phi\.git#/.test(v));
	return spec ? { url: spec.replace(/^git\+/, "").split("#")[0], sha: spec.split("#")[1] } : undefined;
}

/** One tick: per package what it did. One package's failure is logged and the next package still runs. */
export async function pinBumpTick(io: PinIo): Promise<{ name: string; did: Did; url?: string }[]> {
	const out: { name: string; did: Did; url?: string }[] = [];
	for (const p of io.packages()) {
		const done = (did: Did, url?: string) => out.push({ name: p.name, did, ...(url ? { url } : {}) });
		try {
			const dep = phiDep(await io.manifest(p)), main = dep && await io.phiMain(dep.url);
			if (!dep || !main || !FULL.test(main)) { done("none"); continue; }
			if (dep.sha === main) { done("same"); continue; }
			const open = (await io.openBumps(p))[0];
			if (open) { done("open", open); continue; }
			const had = io.opened()[p.name];
			// A recovered branch may have proposed an intermediate pin. Once it lands, the same target is eligible again.
			if (had?.sha === main && (!had.from || had.from === dep.sha)) { done("tried", had.url); continue; }
			const url = await io.bump(p, main);
			io.save({ ...io.opened(), [p.name]: { from: dep.sha, sha: main, url } });
			io.log(`package ${p.name}: pin ${dep.sha.slice(0, 7)} toward ${main.slice(0, 7)}: ${url}`);
			done("bumped", url);
		} catch (e) {
			io.log(`package ${p.name}: pin bump failed: ${String((e as Error).message ?? e).split("\n")[0]}`);
			done("failed");
		}
	}
	return out;
}

/** Metadata pins change the manifest alone. Dependency pins must also update the lock. */
export function bumpIn(pd: string, name: string, sha: string, o: { install: (pd: string) => void; autoMerge: AutoMerge; to: (text: string, sha: string) => string }): string {
	if (!FULL.test(sha)) throw new Error(`pin ${sha} is not a full 40-character sha`);
	const pj = join(pd, "package.json");
	const text = readFileSync(pj, "utf8"), next = o.to(text, sha);
	if (phiDep(next)?.sha !== sha) throw new Error(`package.json does not carry ${sha}`);
	writeFileSync(pj, next);
	const files = ["package.json"];
	if (!JSON.parse(text).phi?.base) {
		o.install(pd);
		if (!readFileSync(join(pd, "package-lock.json"), "utf8").includes(sha)) throw new Error(`package-lock.json does not carry ${sha}`);
		files.push("package-lock.json");
	}
	return o.autoMerge({ branch: `${BUMP_BRANCH}${sha.slice(0, 12)}`, title: `deps: base ${sha.slice(0, 12)} (pin bump, phi main moved)`, files,
		run: (cmd, a) => execFileSync(cmd, a, { cwd: pd, encoding: "utf8" }).trim(), copy: (f, wt) => copyFileSync(join(pd, f), join(wt, f)) });
}

const slugOf = (url: string) => /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(url)?.[1];
const out = (cmd: string, a: string[], cwd?: string) => execFileSync(cmd, a, { cwd, encoding: "utf8", timeout: 300_000, stdio: ["ignore", "pipe", "pipe"] }).trim();

/** The real world: git ls-remote, gh, a shallow clone of the package, npm for its lockfile. */
export async function realIo(): Promise<PinIo> {
	const { kvGet, kvSet, logAdd } = await import("../core/phidb.ts");
	const { readConfig } = await import("../core/config.ts");
	const nightly = await import("../../scripts/nightly.mjs" as string) as { autoMergePr: AutoMerge; pinned: (text: string) => { to: (sha: string) => string } };
	const slug = (p: Pkg) => { const s = slugOf(p.repo); if (!s) throw new Error(`no GitHub slug in ${p.repo}`); return s; };
	return {
		packages: () => readConfig().release.packages,
		manifest: async p => Buffer.from(out("gh", ["api", `repos/${slug(p)}/contents/package.json`, "--jq", ".content"]), "base64").toString("utf8"),
		phiMain: async url => out("git", ["ls-remote", url, "refs/heads/main"]).split(/\s/)[0] || undefined,
		openBumps: async p => (JSON.parse(out("gh", ["pr", "list", "--repo", slug(p), "--state", "open", "--json", "url,headRefName", "--limit", "100"])) as { url: string; headRefName: string }[])
			.filter(r => r.headRefName.startsWith(BUMP_BRANCH)).map(r => r.url),
		bump: async (p, sha) => {
			const pd = mkdtempSync(join(tmpdir(), "phi-pin-bump-"));
			try {
				out("git", ["clone", "-q", "--depth", "1", p.repo, pd]);
				return bumpIn(pd, p.name, sha, { to: (text, s) => nightly.pinned(text).to(s), autoMerge: nightly.autoMergePr,
					install: d => { out("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], d); } });
			} finally { rmSync(pd, { recursive: true, force: true }); }
		},
		opened: () => kvGet<Opened>("pin-bump", {}), save: s => { kvSet("pin-bump", s); },
		log: m => { logAdd("health", { at: new Date().toISOString(), problem: m }); },
	};
}

/** The health runner's call: one tick on the real world. */
export const pinBumpRun = async () => pinBumpTick(await realIo());
