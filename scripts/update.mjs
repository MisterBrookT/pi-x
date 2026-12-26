#!/usr/bin/env node
// pi-x's own update, without phi (separate.md, 2026-12-25): one folder per version and a link that Pi's settings name.
//   node scripts/update.mjs [commit]        build that commit (default: main's newest), check it, switch ~/.pix/live to it
//   node scripts/update.mjs --back [commit] switch back to the version before (or to a kept one); needs neither Pi nor npm;
//                                           stops when a job runs that the older version cannot follow, unless --force
//   node scripts/update.mjs --status        what is live, what --back goes to, which sessions still run another version, and the
//                                           median time from a merge until every session runs it (logs/merge-to-sessions.jsonl)
// A running session broke when its folder was updated in place, so a version's folder never changes once it is built. A build or
// check that fails switches nothing. Versions with the same package-lock.json share one node_modules (~/.pix/deps): Node keeps every
// module it loaded, by path, until the process ends, so a folder per version left 22 MB in a session at each reload in place
// (2026-12-26: three sessions ran out of memory). Only Node's own modules here: going back must work when nothing else does.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { timesLog, writeRow } from "../plugins/update/times.ts";
import { writeProbe } from "./newest-models.mjs";
import { configFiles, namesIn } from "./rename-config.mjs";

const REPO = "https://github.com/MisterBrookT/pi-x.git", KEEP = 3, CHECK_MS = 90_000, RENEW_MS = 8 * 60_000, GOAL_MS = 180_000, LAST = 20;
const DAEMON = "dev.brook.phi-proactive";
const say = m => console.log(`[update] ${m}`);
export const pixHome = (env = process.env) => env.PIX_HOME || join(homedir(), ".pix");
/** Real paths: a session records the real folder it runs from, and the two are compared. */
const places = given => {
	let home = given; try { home = realpathSync(given); } catch { /* not made yet */ }
	return { releases: join(home, "releases"), deps: join(home, "deps"), live: join(home, "live"), previous: join(home, "live.previous"), run: join(home, "run"), mirror: join(home, "repo.git"), lock: join(home, "update.lock") };
};
const target = link => { try { return readlinkSync(link); } catch { return undefined; } };
/** Checked, and its dependencies are there. */
const isBuilt = dir => existsSync(join(dir, ".checked")) && existsSync(join(dir, "node_modules"));

/** Point `link` at `dir` in one step: there is no moment without a link. */
function point(link, dir) {
	const tmp = `${link}.new-${process.pid}`;
	rmSync(tmp, { force: true }); symlinkSync(dir, tmp); renameSync(tmp, link);
}

function alive(pid) { try { process.kill(pid, 0); return true; } catch (e) { return e.code !== "ESRCH"; } }

/** One update at a time. A lock whose process is gone is taken over. */
export function withLock(home, fn) {
	const { lock } = places(home); mkdirSync(home, { recursive: true });
	const take = () => writeFileSync(lock, String(process.pid), { flag: "wx" });
	try { take(); } catch (e) {
		if (e.code !== "EEXIST") throw e;
		const pid = Number(readFileSync(lock, "utf8"));
		if (pid && alive(pid)) throw new Error(`another update is running (pid ${pid})`);
		rmSync(lock, { force: true }); take();
	}
	const free = () => rmSync(lock, { force: true });
	return Promise.resolve().then(fn).finally(free);
}

/** The full commit id of `want` in a bare copy of the repo, fetched now. */
export function resolveCommit(home, want = "main", repo = process.env.PIX_REPO || REPO) {
	const { mirror } = places(home), git = (...a) => execFileSync("git", a, { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
	if (!existsSync(mirror)) git("clone", "-q", "--bare", repo, mirror);
	git("-C", mirror, "fetch", "-q", "origin", "+refs/heads/*:refs/heads/*");
	return git("-C", mirror, "rev-parse", "--verify", `${want}^{commit}`);
}

const npmCi = dir => execFileSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"], timeout: 600_000 });

/** Link `dir`'s node_modules to the one of its package-lock.json and this Node, installed when it is new. Installed under another
 *  name, so a cut install is never used. */
function linkDeps(home, dir, install) {
	const { deps } = places(home), lock = readFileSync(join(dir, "package-lock.json"));
	const mine = join(deps, createHash("sha256").update(`${process.version} ${process.arch}\n`).update(lock).digest("hex").slice(0, 12));
	if (!existsSync(mine)) {
		const tmp = `${mine}.building-${process.pid}`;
		rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
		try {
			for (const f of ["package.json", "package-lock.json", ".npmrc"]) if (existsSync(join(dir, f))) copyFileSync(join(dir, f), join(tmp, f));
			install(tmp); renameSync(tmp, mine);
		} catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
	}
	symlinkSync(join(mine, "node_modules"), join(dir, "node_modules"));
}
/** Delete the dependencies no version folder links to, and what a cut install left. */
function dropDeps(home) {
	const { releases, deps } = places(home), list = d => existsSync(d) ? readdirSync(d) : [];
	const used = new Set(list(releases).map(n => target(join(releases, n, "node_modules"))).filter(Boolean).map(l => dirname(l)));
	for (const d of list(deps).map(n => join(deps, n))) if (!used.has(d)) rmSync(d, { recursive: true, force: true });
}

/** When `sha` was merged: its committer time (a squash merge sets it), in ms. */
const mergedAt = (home, sha) => 1000 * Number(execFileSync("git", ["-C", places(home).mirror, "show", "-s", "--format=%ct", sha], { encoding: "utf8" }).trim());

/** The folder of `sha`: its files and a link to its dependencies. Built beside its final name, so a cut build is never taken for a version. */
export function build(home, sha, install = npmCi) {
	const { releases, mirror } = places(home), dir = join(releases, sha.slice(0, 12)), tmp = `${dir}.building`;
	if (isBuilt(dir)) return dir;
	for (const d of [tmp, dir]) rmSync(d, { recursive: true, force: true });
	mkdirSync(tmp, { recursive: true });
	try {
		const tar = execFileSync("git", ["-C", mirror, "archive", sha], { maxBuffer: 256 << 20 });
		execFileSync("tar", ["-x", "-C", tmp], { input: tar });
		linkDeps(home, tmp, install);
		writeFileSync(join(tmp, "RELEASE"), `${sha}\n`);
		try { writeFileSync(join(tmp, ".merged"), String(mergedAt(home, sha))); } catch { /* no merge time: this version is not measured */ }
		renameSync(tmp, dir);
	} catch (e) { rmSync(tmp, { recursive: true, force: true }); throw e; }
	return dir;
}

/** A local model that always answers "pix-ok". */
async function fakeModel() {
	const server = createServer((req, res) => {
		req.resume(); req.on("end", () => {
			res.writeHead(200, { "content-type": "text/event-stream" });
			const send = (delta, more = {}, finish = null) => res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`);
			send({ role: "assistant", content: "pix-ok" }); send({}, { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }, "stop");
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise(done => server.listen(0, "127.0.0.1", done));
	return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => { server.closeAllConnections(); server.close(); } };
}

/** Pi, in an empty home with only this version installed, loads every extension and answers one prompt. Throws what went wrong. */
export async function check(dir, pi = "pi") {
	const home = mkdtempSync(join(tmpdir(), "pix-check-")), agent = join(home, ".pi/agent"), model = await fakeModel();
	try {
		mkdirSync(agent, { recursive: true });
		writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [dir], defaultProvider: "fake", defaultModel: "fake" }));
		writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: { fake: { baseUrl: model.url, api: "openai-completions", apiKey: "fake", models: [{ id: "fake" }] } } }));
		// Nothing of the session that runs the update reaches the check.
		const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PHI|PI|PIX)_/.test(k)));
		Object.assign(env, { HOME: home, PI_CODING_AGENT_DIR: agent, PHI_HOME: join(home, ".phi"), PIX_HOME: join(home, ".pix"), PI_OFFLINE: "1" });
		const r = await run(pi, ["--print", "--no-session", "--no-context-files", "--model", "fake/fake", "Say pix-ok"], { cwd: home, env });
		const broken = r.err.split("\n").filter(l => /extension|cannot find|error/i.test(l));
		if (r.why) throw new Error(`${r.why}: ${r.err.trim().slice(-400)}`);
		if (broken.length) throw new Error(`Pi reported: ${broken.slice(0, 5).join(" | ").slice(0, 600)}`);
		if (!r.out.includes("pix-ok")) throw new Error(`no answer from the test session: ${(r.out + r.err).trim().slice(-400)}`);
		const out = join(home, "models.json"), m = await run(pi, ["--print", "--no-session", "--no-context-files", "--model", "fake/fake", "-e", writeProbe(home, dir, out), "x"], { cwd: home, env });
		if (!existsSync(out)) throw new Error(`the models could not be read: ${(m.why ?? m.err).trim().slice(-400)}`);
		const { old, providers } = JSON.parse(readFileSync(out, "utf8"));
		if (old.length) throw new Error(`not Pi's newest models: ${old.join("; ")}`);
		return providers;
	} finally { model.close(); rmSync(home, { recursive: true, force: true, maxRetries: 3 }); }
}
function run(cmd, args, opts) {
	return new Promise(done => {
		const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"] }), got = { out: "", err: "" };
		const timer = setTimeout(() => { got.why = `no end after ${CHECK_MS / 1000} s`; child.kill("SIGKILL"); }, CHECK_MS);
		child.stdout.on("data", d => { got.out += d; }); child.stderr.on("data", d => { got.err += d; });
		child.once("error", e => { clearTimeout(timer); done({ ...got, why: e.message }); });
		child.once("close", code => { clearTimeout(timer); done({ ...got, why: got.why ?? (code ? `exit ${code}` : undefined) }); });
	});
}

/** The sessions running from a version folder, from their own records (~/.pix/run/<pid>.json {pid, root, name}). Throws when a
 *  live process's record cannot be read: which version it uses is then not known. */
export function sessionsOf(home) {
	const { run: dir } = places(home), out = [];
	for (const f of existsSync(dir) ? readdirSync(dir) : []) {
		const pid = Number(/^(\d+)\.json$/.exec(f)?.[1]);
		if (!pid || !alive(pid)) continue;
		let row; try { row = JSON.parse(readFileSync(join(dir, f), "utf8")); } catch { /* below */ }
		if (row?.pid !== pid || typeof row.root !== "string") throw new Error(`the record of process ${pid} cannot be read`);
		out.push({ pid, root: row.root, name: String(row.name || pid), ...(Number.isFinite(row.loadedAt) ? { loadedAt: row.loadedAt } : {}) });
	}
	return out;
}

/** Delete old versions: never live, the one before, the newest few, or one a session uses. When that is not known, nothing goes. */
export function prune(home) {
	const p = places(home), keep = new Set([target(p.live), target(p.previous)]);
	try { for (const s of sessionsOf(home)) keep.add(s.root); } catch (e) { say(`old versions kept: ${e.message}`); return []; }
	const dirs = readdirSync(p.releases).map(n => join(p.releases, n)).filter(d => lstatSync(d).isDirectory()).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	const gone = dirs.slice(KEEP).filter(d => !keep.has(d));
	for (const d of gone) rmSync(d, { recursive: true, force: true });
	dropDeps(home);
	return gone;
}

const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** The 4u service, only when its launchd entry runs from this link. -> what happened, or undefined. */
export function restartDaemon(home, o = {}) {
	const plist = o.plist ?? join(homedir(), "Library/LaunchAgents", `${DAEMON}.plist`), sh = o.spawn ?? spawnSync;
	let text = ""; try { text = readFileSync(plist, "utf8"); } catch { return undefined; }
	if (!text.includes(`${places(home).live}/`)) return undefined;
	const target = `gui/${process.getuid?.()}/${DAEMON}`, pid = () => /^\s*pid = (\d+)/m.exec(sh("launchctl", ["print", target], { encoding: "utf8", timeout: 30_000 }).stdout ?? "")?.[1];
	const before = pid(), r = sh("launchctl", ["kickstart", "-k", target], { encoding: "utf8", timeout: 30_000 });
	if (r.status === 0) return "4u service restarted";
	// kickstart can take longer than its limit on a busy Mac while the service did restart (2026-12-25): the process id says.
	return newPid(pid, before, o.sleep ?? pause) ? "4u service restarted (slowly)" : `4u service NOT restarted: ${(r.stderr || r.error?.message || "").trim()}`;
}
/** launchd starts the new process a moment after kickstart gave up: look for up to 30 s. */
function newPid(pid, before, sleep) {
	for (let i = 0; i < 16; i++) { const now = pid(); if (now && now !== before) return now; if (i < 15) sleep(2000); }
	return undefined;
}

/** phi's hub loads pi-x's web parts at its start. When Pi runs pi-x from this link and phi is there, phi renews its hub. A scratch
 *  home is not in Pi's settings, so it never touches the real hub. -> what happened, or undefined. A failure never fails the update. */
export function renewHub(home, o = {}) {
	const agent = o.agent ?? process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent"), phi = o.phi ?? join(homedir(), ".phi/live/scripts/phi.mjs");
	const real = p => { try { return realpathSync(p); } catch { return undefined; } };
	let listed = [];
	try { listed = JSON.parse(readFileSync(join(agent, "settings.json"), "utf8")).packages ?? []; } catch { return undefined; }
	// The link itself is compared, not its target: a release folder named directly does not follow it.
	const live = places(home).live, same = path => basename(path) === "live" && real(dirname(path)) === dirname(live);
	if (!existsSync(phi) || !listed.some(p => same(resolve(agent, String(p?.source ?? p).replace(/^~(?=\/)/, homedir()))))) return undefined;
	const r = (o.spawn ?? spawnSync)(process.execPath, [phi, "hub", "renew"], { encoding: "utf8", timeout: RENEW_MS });
	if (r.status === 0) return "phi's hub serves this version";
	if (r.status === 2) return "phi's hub NOT renewed: this phi does not know `hub renew`";
	return `phi's hub NOT renewed: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split("\n")[0]}`;
}

// Merge to sessions: the rows are written by plugins/update/times.ts; this side marks each version and reads the median.
const num = file => { try { const n = Number(readFileSync(file, "utf8")); return Number.isFinite(n) && n > 0 ? n : undefined; } catch { return undefined; } };
/** The next version went live before every session ran this one. */
function leftUnmeasured(home, dir) {
	const merged = num(join(dir, ".merged")), at = num(join(dir, ".live-at"));
	if (merged && at && !existsSync(join(dir, ".measured"))) writeRow(home, dir, { merged, live: at, allOn: null, replaced: Date.now() });
}
/** Median of the last 20 versions that went live by themselves; red over 3 min. One started by hand (`hand`) says nothing about that.
 *  One replaced after the goal had passed counts as the slowest; one replaced sooner could still have made it: not in the median, but told. */
export function mergeToSessions(home) {
	let rows = []; try { rows = readFileSync(timesLog(home), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(r => !r.hand).slice(-LAST); } catch { /* none yet */ }
	const early = r => r.allOn === null && r.replaced - r.merged <= GOAL_MS, counted = rows.filter(r => !early(r));
	const d = counted.map(r => r.allOn === null ? Infinity : r.allOn - r.merged).sort((a, b) => a - b), m = d[Math.floor((d.length - 1) / 2)];
	return { n: d.length, median: d.length && Number.isFinite(m) ? m : null, red: d.length > 0 && m > GOAL_MS, replaced: rows.length - d.length };
}

/** Live -> `dir`. The version left is what --back goes to, unless we are going back. */
export function switchTo(home, dir, { back = false, hand = false } = {}) {
	const p = places(home), was = target(p.live);
	if (was === dir) return was;
	if (!back && was && existsSync(was)) { point(p.previous, was); leftUnmeasured(home, was); }
	// Only a step forward is measured: going back is no merge.
	if (!back && existsSync(join(dir, ".merged"))) { try { writeFileSync(join(dir, ".live-at"), String(Date.now()), { flag: "wx" }); if (hand) writeFileSync(join(dir, ".by-hand"), ""); } catch { /* live before */ } }
	point(p.live, dir);
	if (back) rmSync(p.previous, { force: true });
	return was;
}

/** Provider names brook's config uses and the version in `dir` does not have: on it those models would be gone (tools 2026-12-26, the
 *  rename of phi-* to pi-*). A version checked before the names were recorded has no pi-*. A config that cannot be read stops nothing. */
export function unknownNames(dir, files = configFiles()) {
	let has; try { has = readFileSync(join(dir, ".providers"), "utf8").split("\n"); } catch { /* an older version */ }
	const used = files.flatMap(f => { try { return namesIn(readFileSync(f, "utf8")); } catch { return []; } });
	return [...new Set(used)].filter(n => has ? !has.includes(n) : n.startsWith("pi-"));
}

/** Is the process of a job's `pid` file ("<pid> <its start, UTC>") still that one? When ps cannot say, a live pid counts. */
function jobRuns(line) {
	const [, id, at] = /^(\d+) (.*)\n$/.exec(line) ?? []; if (!id) return false;
	try { process.kill(Number(id), 0); } catch (e) { if (e.code === "ESRCH") return false; }
	const now = spawnSync("/bin/ps", ["-o", "lstart=", "-p", id], { encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" }, timeout: 5000 });
	return !at || now.status !== 0 || Math.abs(Date.parse(`${now.stdout.trim()} UTC`) - Date.parse(`${at} UTC`)) <= 1000;
}
/** Jobs that run from ~/.pix/jobs (plugins/job/disk.ts) when the version in `dir` does not know that folder: on it they would go on
 *  without limits and nobody would hear their result (tools 2026-12-26). */
function strandedJobs(home, dir) {
	if (existsSync(join(dir, "plugins/job/disk.ts"))) return [];
	const root = join(home, "jobs"), names = d => { try { return readdirSync(d); } catch { return []; } };
	return names(root).flatMap(s => names(join(root, s)).map(n => join(root, s, n))).flatMap(d => {
		try {
			const line = readFileSync(join(d, "pid"), "utf8"); if (existsSync(join(d, "exit")) || !jobRuns(line)) return [];
			const j = JSON.parse(readFileSync(join(d, "job.json"), "utf8"));
			return [`job ${j.id} of ${j.session || basename(dirname(d))} (pid ${line.split(" ")[0]}): ${String(j.command).split("\n")[0].slice(0, 80)}`];
		} catch { return []; } // no job, or it never started
	});
}
function noStranded(home, dir) {
	const jobs = strandedJobs(home, dir);
	if (jobs.length) throw new Error(`${basename(dir)} cannot follow jobs that run now:\n  ${jobs.join("\n  ")}\nLet them end or stop them in their session, or add --force: they then go on without limits, and their result is not told`);
	return dir;
}

/** Where --back goes: the kept version named, else the one before. */
export function backTarget(home, want) {
	const p = places(home);
	if (!want) { const dir = target(p.previous); if (!dir || !isBuilt(dir)) throw new Error("no version before this one is kept; name one: --back <commit>"); return dir; }
	const hits = (existsSync(p.releases) ? readdirSync(p.releases) : []).filter(n => (n.startsWith(want) || want.startsWith(n)) && isBuilt(join(p.releases, n)));
	if (hits.length !== 1) throw new Error(hits.length ? `${want} names ${hits.length} versions` : `${want} is not kept`);
	return join(p.releases, hits[0]);
}

function status(home) {
	const p = places(home), live = target(p.live);
	say(`live: ${live ? basename(live) : "none"}; --back goes to: ${basename(target(p.previous) ?? "nothing")}`);
	let others = []; try { others = sessionsOf(home).filter(s => s.root !== live); } catch (e) { say(e.message); }
	if (others.length) say(`still on another version: ${others.map(s => `${s.name} (${basename(s.root)})`).join(", ")}. /reload moves one by hand.`);
	const m = mergeToSessions(home);
	const early = m.replaced ? `; ${m.replaced} more replaced by the next version within 180 s` : "";
	if (m.n || early) say(`merge to every session: median ${m.median === null ? m.n ? "never all" : "none yet" : `${Math.round(m.median / 1000)} s`} over the last ${m.n} versions${m.red ? " (red: over 180 s)" : ""}${early}`);
}

export async function update(home, want, o = {}) {
	const p = places(home), sha = resolveCommit(home, want, o.repo), dir = join(p.releases, sha.slice(0, 12));
	if (target(p.live) === dir) { say(`${basename(dir)} is live already`); return dir; }
	if (!isBuilt(dir)) {
		say(`building ${basename(dir)}`); build(home, sha, o.install);
		say("checking it in an empty home");
		try { const providers = await (o.check ?? check)(dir); if (providers) writeFileSync(join(dir, ".providers"), providers.join("\n")); } catch (e) { rmSync(dir, { recursive: true, force: true }); dropDeps(home); throw e; } // new dependencies may be the fault
		writeFileSync(join(dir, ".checked"), `${new Date().toISOString()}\n`);
	}
	finish(home, dir, { hand: o.hand }, o);
	return dir;
}
function finish(home, dir, how, o = {}) {
	const unknown = unknownNames(dir);
	if (unknown.length) throw new Error(`${basename(dir)} does not know ${unknown.join(", ")}, which your config names. First: node ${join(import.meta.dirname, "rename-config.mjs")} ${unknown[0].startsWith("pi-") ? "phi" : "pi"} --write`);
	const was = switchTo(home, dir, how);
	say(`live: ${was ? `${basename(was)} -> ` : ""}${basename(dir)}`);
	const d = (o.restartDaemon ?? restartDaemon)(home); if (d) say(d);
	const gone = prune(home); if (gone.length) say(`deleted ${gone.map(g => basename(g)).join(", ")}`);
}

async function main(args) {
	const home = pixHome(), words = args.filter(a => !a.startsWith("--")), flags = args.filter(a => a.startsWith("--"));
	const unknown = flags.find(f => !["--back", "--force", "--status"].includes(f));
	if (unknown || words.length > 1) throw new Error(`usage: update.mjs [commit] | --back [commit] [--force] | --status`);
	if (!flags.includes("--status")) {
		const before = target(places(home).live);
		await withLock(home, () => flags.includes("--back") ? finish(home, flags.includes("--force") ? backTarget(home, words[0]) : noStranded(home, backTarget(home, words[0])), { back: true }) : update(home, words[0], { hand: !process.env.PIX_FOLLOW }));
		// After the lock: it can take minutes, and --back must stay possible meanwhile.
		if (target(places(home).live) !== before) { const h = renewHub(home); if (h) say(h); }
	}
	status(home);
}
// The real path: this script is called through ~/.pix/live, which is a link.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main(process.argv.slice(2)).catch(e => { console.error(`[update] nothing was switched: ${e.message}`); process.exitCode = 1; });
