#!/usr/bin/env node
// Follow main: a new commit goes live by itself, with the same scripts/update.mjs a person runs (build, check, switch).
// Only with `knobs.update.follow` true. launchd (scripts/dev.brook.pix-follow.plist) starts one look every 30 s, never two at once.
// - A commit is taken once. After `update.mjs --back` the version stays back until main has a newer commit.
// - When all that moved since the live version is tests, docs or lists CI reads, nothing is installed and no session reloads.
// - A commit that fails twice is left alone and its owner is told once; the version before stays live.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lookPin, realPin } from "./pi-pin.mjs";
import { pixHome } from "../plugins/shared/phi-home.ts";
import { resolveCommit } from "./update.mjs";

const REPO = "https://github.com/MisterBrookT/pi-x.git", TRIES = 2, UPDATE_MS = 20 * 60_000;

/** The same rule as phi's scripts/release.mjs notReadLive (phi owns it; tools 12-26). tests/helpers and tests/fixtures are not in it. */
const CI_LISTS = ["quarantine", "file-size-baseline", "knip-baseline", "types-baseline"].map(n => `tests/${n}.json`);
const UNREAD = /^(tests\/(?!helpers\/|fixtures\/).+\.mjs|docs\/.+\.md)$/;
/** True when the live version reads none of these files. Nothing known to have moved: false, so it is installed. */
export const notReadLive = changed => changed.length > 0 && changed.every(f => CI_LISTS.includes(f) || UNREAD.test(f));
/** The files that differ between the live commit and `sha`; [] when git cannot tell. */
export function movedFiles(home, live, sha, repo) {
	try {
		resolveCommit(home, sha, repo);
		return execFileSync("git", ["-C", join(home, "repo.git"), "diff", "--no-renames", "--name-only", "-z", live, sha], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
	} catch { return []; }
}

/** One look. `d` = the outside world (real() below). State: {seen: the last commit dealt with, sha + tries: the one failing now}. */
export async function look(d) {
	if (!d.enabled()) return "off";
	const live = d.live(); if (!live) return "nothing installed yet";
	const sha = d.newest(), s = d.load();
	if (sha.startsWith(live)) { if (s.seen !== sha) d.save({ seen: sha }); return "up to date"; }
	if (s.seen === sha) return "dealt with";
	if (notReadLive(d.moved(live, sha))) { d.save({ seen: sha }); d.log(`${sha.slice(0, 12)} changes only tests, docs or lists that CI reads; ${live} stays`); return "no release"; }
	const r = d.update(sha), text = r.out.trim();
	if (r.code === 0) {
		d.save({ seen: sha }); d.log(`${sha.slice(0, 12)} is live\n${text}`);
		const half = text.split("\n").filter(l => /\bNOT\b/.test(l)); // live, but the hub or the 4u service did not follow
		if (half.length) await d.tell(sha, `pi-x ${sha.slice(0, 12)} is live, but: ${half.join(" ")}`);
		return "updated";
	}
	if (/another update is running/.test(text)) return "busy";
	const tries = (s.sha === sha ? s.tries : 0) + 1, why = text.split("\n").at(-1).slice(0, 400);
	d.log(`${sha.slice(0, 12)} failed, try ${tries}: ${why}`);
	if (tries < TRIES) { d.save({ ...s, sha, tries }); return "failed"; }
	// Told first: when that fails, the next look tries again.
	await d.tell(sha, `pi-x ${sha.slice(0, 12)} did not go live, ${live} stays: ${why}`);
	d.save({ seen: sha }); return "given up";
}

async function real() {
	const home = pixHome(), file = join(home, "follow.json"), here = dirname(fileURLToPath(import.meta.url));
	const { readConfig } = await import("../plugins/shared/config.ts");
	return {
		enabled: () => readConfig().knobs.update.follow,
		live: () => { try { return basename(realpathSync(join(home, "live"))); } catch { return undefined; } },
		newest: () => execFileSync("git", ["ls-remote", process.env.PIX_REPO || REPO, "refs/heads/main"], { encoding: "utf8", timeout: 20_000 }).split("\t")[0],
		moved: (live, sha) => movedFiles(home, live, sha),
		load: () => existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {},
		save: s => { mkdirSync(home, { recursive: true }); writeFileSync(`${file}.new`, JSON.stringify(s)); renameSync(`${file}.new`, file); },
		update: sha => { const r = spawnSync(process.execPath, [join(here, "update.mjs"), sha], { encoding: "utf8", timeout: UPDATE_MS, env: { ...process.env, PIX_FOLLOW: "1" } }); return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error?.message ?? ""}` }; },
		tell: (sha, text) => alertOwner("pix-follow", `pix-update:${sha.slice(0, 12)}`, text),
		log: m => console.log(`[follow ${new Date().toISOString()}] ${m}`),
	};
}
async function alertOwner(from, key, text) {
	const { deliverAlert } = await import("../plugins/chat/alert.ts"), { readOwners, repoOwner } = await import("../plugins/health/owners.ts");
	await deliverAlert({ to: repoOwner(readOwners(), "pi-x"), from, key, text });
}
/** The Pi the tests run on (pi-pin.mjs), after the look at main: a problem there never holds an update. */
async function pin() {
	const { readConfig } = await import("../plugins/shared/config.ts");
	return lookPin(realPin({ repo: REPO, home: pixHome(), enabled: () => readConfig().knobs.update.pin,
		tell: (url, text) => alertOwner("pi-pin", `pi-pin:${url}`, text), log: m => console.log(`[pi-pin ${new Date().toISOString()}] ${m}`) }));
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	const failed = name => e => { console.error(`[${name} ${new Date().toISOString()}] ${String(e.message ?? e).split("\n")[0]}`); process.exitCode = 1; };
	await real().then(look).catch(failed("follow"));
	await pin().catch(failed("pi-pin"));
}
