// Keep the Pi this repo's tests run on (package.json devDependencies) at the Pi installed on this Mac. follow.mjs calls it; only with
// `knobs.update.pin` true. Different: an auto-merge PR with package.json and package-lock.json, on a branch deps/pi-<version>, where
// CI also runs the nightly tier and the macOS files. Red: the PR stays open and the owner is told once. The live version never changes here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DAY = 86_400_000, HOUR = 3_600_000, PI = "@earendil-works/pi-coding-agent", BRANCH = "deps/pi-";
const RED = ["FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ERROR"];

/** One look. `d` = the outside world (real() below). State: {next: not before this time, opened: when the last PR was,
 *  told: the PR already reported}. A PR for an older Pi gives way to the new one; one closed by hand comes back a day later at the soonest. */
export async function lookPin(d) {
	if (!d.enabled()) return "off";
	const s = d.load(), now = d.now();
	if (now < (s.next ?? 0)) return "not yet";
	d.save({ ...s, next: now + HOUR }); // also after an error: never every 30 s
	const want = d.installed(), pin = d.pinned();
	if (!/^\d+\.\d+\.\d+$/.test(want)) throw new Error(`the installed Pi has no plain version: ${want}`);
	if (want === pin) { d.save({ next: now + DAY }); return "in step"; }
	const prs = d.openPrs().filter(p => p.headRefName.startsWith(BRANCH)), pr = prs.find(p => p.headRefName === `${BRANCH}${want}`);
	if (!pr) {
		if (!prs.length && now < (s.opened ?? 0) + DAY) return "closed by hand";
		const url = d.open(want, `${BRANCH}${want}`); d.log(`pin ${pin} -> ${want}: ${url}`);
		d.save({ next: now + HOUR, opened: now });
		for (const old of prs) d.close(old.url, url);
		return "opened";
	}
	const red = (pr.statusCheckRollup ?? []).filter(c => RED.includes(c.conclusion || c.state)).map(c => c.name ?? c.context);
	if (!red.length || s.told === pr.url) return "waiting";
	await d.tell(pr.url, `pi-x's tests fail on Pi ${want}, which this Mac runs: ${red.join(", ")}. ${pr.url} stays open; the live pi-x is unchanged.`);
	d.save({ ...s, next: now + HOUR, told: pr.url });
	return "told";
}

/** The real world. `repo` = the GitHub URL; `tell(key, text)` sends the alert. */
export function realPin({ repo, home, enabled, tell, log }) {
	const file = join(home, "pi-pin.json"), slug = repo.replace(/^https:\/\/github\.com\/|\.git$/g, "");
	const sh = (cmd, args, o = {}) => execFileSync(cmd, args, { encoding: "utf8", timeout: 300_000, stdio: ["ignore", "pipe", "pipe"], ...o }).trim();
	return {
		enabled, tell, log, now: Date.now,
		load: () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {},
		save: s => { writeFileSync(`${file}.new`, JSON.stringify(s)); renameSync(`${file}.new`, file); },
		installed: () => sh("pi", ["--version"]).split("\n").at(-1),
		pinned: () => JSON.parse(sh("gh", ["api", `repos/${slug}/contents/package.json`, "-H", "Accept: application/vnd.github.raw+json"])).devDependencies[PI],
		openPrs: () => JSON.parse(sh("gh", ["pr", "list", "-R", slug, "--state", "open", "--limit", "100", "--json", "url,headRefName,statusCheckRollup"])),
		close: (url, by) => { sh("gh", ["pr", "close", url, "--delete-branch", "--comment", `Replaced by ${by}.`]); },
		open: (version, branch) => {
			const dir = mkdtempSync(join(tmpdir(), "pi-pin-")), git = (...a) => sh("git", ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential", ...a], { cwd: dir });
			try {
				git("clone", "-q", "--depth", "1", repo, ".");
				const names = Object.keys(JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).devDependencies).filter(n => n.startsWith("@earendil-works/"));
				sh("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--save-dev", "--save-exact", ...names.map(n => `${n}@${version}`)], { cwd: dir });
				git("checkout", "-q", "-b", branch); git("add", "package.json", "package-lock.json");
				git("commit", "-q", "-m", `tests: run on Pi ${version}`); git("push", "-q", "-f", "origin", `${branch}:refs/heads/${branch}`);
				const url = sh("gh", ["pr", "create", "-R", slug, "--head", branch, "--base", "main", "--title", `tests: run on Pi ${version}`, "--body", "Opened by scripts/pi-pin.mjs: this Mac runs this Pi. CI runs the nightly tier and the macOS files too; GitHub merges it when green."]);
				sh("gh", ["pr", "merge", url, "--auto", "--squash"]);
				return url;
			} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
		},
	};
}
