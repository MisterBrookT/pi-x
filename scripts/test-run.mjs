// Runs test files, each in its own `node --test` process with tests/helpers/hermetic.mjs preloaded; scripts/test.mjs picks them.
// pi-x's own copy of the parts it uses from phi's scripts/test-run.mjs (2026-12-25), so its tests need no phi checkout.
// Rows {at, name, ms, ok, cpuMs, rssMb} go to ~/.phi/timings.jsonl, which phi's runner writes too.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { availableParallelism, freemem, homedir } from "node:os";
import { dirname, join } from "node:path";
import { runTemp } from "./test-temp.mjs";

const root = join(import.meta.dirname, "..");
/** A file that runs longer than this is killed. */
const HANG_MS = 180_000, QUARANTINED_HANG_MS = 60_000;
// Force-exit: a teardown that threw left a server listening, and node waited on it for ever (2026-12-09).
const TEST_FLAGS = ["--test-force-exit", `--test-timeout=${HANG_MS}`];
/** The whole suite never runs on the Mac: the night is a GitHub workflow (nightly.yml). */
export const FULL_RUN_REFUSED = "full run is nightly only; npm test runs the tests your change touches";
const hermeticArgs = () => ["--import", join(root, "tests/helpers/hermetic.mjs")];
const BROWSER_JOBS = 2;
const BROWSER = /from ["']playwright["']|import\(["']playwright["']\)|chromium\.launch|webkit\.launch/;
const isBrowserTest = file => { try { return BROWSER.test(readFileSync(join(root, file), "utf8")); } catch { return false; } };

/** brook 12-09 (Goal 2): CI runs the pr files as parallel jobs. `--shard i/n` -> this job's part: the slowest first, each
 *  to the part with the least measured seconds so far (tests/tiers.json; an unlisted file counts 1 s). */
export function shardOf(files, spec, seconds = {}) {
  const [i, n] = spec.split("/").map(Number);
  if (!(n >= 1 && i >= 1 && i <= n)) throw Error(`bad --shard "${spec}" (want i/n, 1 <= i <= n)`);
  const load = Array(n).fill(0), part = Array.from({ length: n }, () => []);
  for (const f of [...files].sort((a, b) => (seconds[b] ?? 1) - (seconds[a] ?? 1) || a.localeCompare(b))) {
    const k = load.indexOf(Math.min(...load)); load[k] += seconds[f] ?? 1; part[k].push(f);
  }
  return part[i - 1];
}

export const TIMINGS = process.env.PHI_TIMINGS ?? join(homedir(), ".phi/timings.jsonl");
/** Append {at, name, ms, ok, cpuMs?, rssMb?} rows to the timing log (never fails the caller). */
export function logTiming(rows, file = TIMINGS) {
  try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, rows.map(r => JSON.stringify({ at: new Date().toISOString(), ...r }) + "\n").join("")); } catch {}
}

// A run started from inside `node --test` must not inherit its child-reporter mode, nor a subagent's identity.
// brook 12-01: also every GIT_* — inside a commit git exports GIT_DIR/GIT_INDEX_FILE (a worktree's GIT_DIR points into the
// main .git), and a test's `git init` in a temp dir then re-inited the real repo with core.bare = true.
export const childEnv = () => { const e = { ...process.env, PHI_PACKAGES: process.env.PHI_PACKAGES ?? "" }; delete e.NODE_TEST_CONTEXT; for (const k of Object.keys(e)) if (k.startsWith("PI_SUBAGENT") || k.startsWith("GIT_")) delete e[k]; return e; };
// brook 2026-12-02 (Vitest spike lost, ~/Documents/agent-output/phi/vitest-spike.md): memory cap. A file starts only when
// the reclaimable free memory covers its estimate (peak RSS per file measured on a 30-file sample: ~200 MB node, ~400 MB
// with a browser), or when nothing else runs, so a loaded Mac runs fewer files at once instead of swapping.
const MEM_FILE_MB = 300, MEM_BROWSER_MB = 600;
const canStart = ({ running, freeMb, needMb }) => running === 0 || freeMb >= needMb;
/** Free + reclaimable memory in MB (macOS: vm_stat free/inactive/speculative/purgeable; elsewhere os.freemem = MemAvailable). */
export function availableMb() {
  if (process.platform === "darwin") try {
    const v = execFileSync("vm_stat", { encoding: "utf8" }), page = +(/page size of (\d+)/.exec(v)?.[1] ?? 16384);
    const n = k => +(new RegExp(`Pages ${k}:\\s+(\\d+)`).exec(v)?.[1] ?? 0);
    return Math.round((n("free") + n("inactive") + n("speculative") + n("purgeable")) * page / 2 ** 20);
  } catch {}
  return Math.round(freemem() / 2 ** 20);
}
/** Shared by both pools: `running` files hold `heldMb` (half counted: a file just started has not peaked yet); a worker
 * waits for any file to end, then re-checks. */
function memoryGate(freeMb = availableMb) {
  let running = 0, heldMb = 0, ended = [];
  const reserve = async needMb => { while (!canStart({ running, freeMb: freeMb() - heldMb / 2, needMb })) await new Promise(r => ended.push(r)); running++; heldMb += needMb; };
  const release = needMb => { running--; heldMb -= needMb; const w = ended; ended = []; for (const r of w) r(); };
  return { reserve, release };
}
// brook 2026-12-03 (test tiers): CPU and peak RSS per file. scripts/test-usage.mjs is preloaded (--import, inherited by
// the file's own test process) and appends process.resourceUsage() to $PHI_USAGE_FILE on exit; the runner sums CPU and
// takes the max RSS over the lines (the `node --test` parent and its child).
const USAGE = join(root, "scripts/test-usage.mjs");
function readUsage(path) {
  let cpuMs = 0, rssMb = 0, n = 0;
  try { for (const l of readFileSync(path, "utf8").split("\n").filter(Boolean)) { const u = JSON.parse(l); cpuMs += u.cpuMs; rssMb = Math.max(rssMb, u.rssMb); n++; } } catch {}
  return n ? { cpuMs: Math.round(cpuMs), rssMb: Math.round(rssMb) } : {};
}

/** PHI_SKIPS_FILE: every test that ran or skipped itself is written there (skip-reporter.mjs); phi's CI names the skipped ones on a Pi update. */
const skipArgs = to => process.env.PHI_SKIPS_FILE ? ["--test-reporter-destination=stdout", `--test-reporter=${join(import.meta.dirname, "skip-reporter.mjs")}`, `--test-reporter-destination=${to}`] : [];

// brook 2026-12-14 (orphaned tests): each file runs in its own process group (detached) so the hang kill takes its whole
// tree; so when this runner ends (exit, Ctrl-C, SIGTERM, a closed terminal) it kills every live group first, or they outlive it.
const liveGroups = new Set();
const killLive = () => { for (const pid of liveGroups) try { process.kill(-pid, "SIGKILL"); } catch {} liveGroups.clear(); };
let guarded = false;
const guard = () => {
  if (guarded) return; guarded = true;
  process.on("exit", killLive);
  for (const [sig, n] of [["SIGINT", 2], ["SIGTERM", 15], ["SIGHUP", 1]]) process.on(sig, () => { killLive(); process.exit(128 + n); });
};
const row = (r, x = {}) => ({ name: r.file, ms: r.ms, ok: r.ok, ...(r.cpuMs != null ? { cpuMs: r.cpuMs, rssMb: r.rssMb } : {}), ...x });
const usageArgs = () => existsSync(USAGE) ? ["--import", USAGE] : [];
/** Run each file in its own `node --test` process, `jobs` at a time (browser files `browserJobs` at a time); a file over
 * `timeoutMs` (the hang timeout) is killed and fails by name. A failed file is rerun once alone: a pass then makes it
 * flaky, not failed. Rows carry wall ms, CPU ms and peak RSS MB. */
export async function runFiles(files, { cwd = root, timeoutMs = HANG_MS, jobs = Math.max(2, availableParallelism() - 1), browserJobs = BROWSER_JOBS, rerun = true, nonBlocking = [], log = TIMINGS, print = s => process.stdout.write(s + "\n"), freeMb } = {}) {
  const rows = [], first = [], again = typeof rerun === "function" ? rerun : () => rerun;
  const hangMs = file => nonBlocking.includes(file) ? Math.min(timeoutMs, QUARANTINED_HANG_MS) : timeoutMs;
  const { reserve, release } = memoryGate(freeMb);
  guard(); // before the root is made: at exit the test processes go first, then their folder
  const temp = runTemp(), tmp = mkdtempSync(join(temp, "phi-usage-"));
  let seq = 0;
  const one = file => new Promise(done => {
    const usage = join(tmp, `${seq++}.jsonl`), pre = usageArgs();
    const t0 = Date.now(), p = spawn(process.execPath, [...pre, ...hermeticArgs(), ...TEST_FLAGS, "--test", "--test-reporter=dot", ...skipArgs(`${usage}.tests`), file], { cwd, env: { ...childEnv(), TMPDIR: temp, PHI_USAGE_FILE: usage }, stdio: ["ignore", "pipe", "pipe"], detached: true });
    if (p.pid) liveGroups.add(p.pid);
    let out = "", timedOut = false;
    p.stdout.on("data", d => out += d); p.stderr.on("data", d => out += d);
    const t = setTimeout(() => { timedOut = true; try { process.kill(-p.pid, "SIGKILL"); } catch {} }, hangMs(file));
    p.on("close", code => { clearTimeout(t); liveGroups.delete(p.pid); if (process.env.PHI_SKIPS_FILE) try { appendFileSync(process.env.PHI_SKIPS_FILE, readFileSync(`${usage}.tests`)); } catch { /* it ended before a test did */ } done({ file, ms: Date.now() - t0, ok: code === 0 && !timedOut, timedOut, out, ...readUsage(usage) }); });
  });
  const pool = (list, n, needMb) => { const q = [...list]; return Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) { const f = q.shift(); await reserve(needMb); const r = await one(f).finally(() => release(needMb)); if (r.ok) rows.push(row(r)); else first.push(r); } })); };
  const browser = files.filter(f => isBrowserTest(f)), rest = files.filter(f => !browser.includes(f));
  await Promise.all([pool(rest, jobs, MEM_FILE_MB), pool(browser, browserJobs, MEM_BROWSER_MB)]);
  const failed = [], flaky = [], timedOut = [], reported = [], why = {};
  for (const f of first) { // alone, one at a time; `rerun` false (or false for this file) takes the first result
    // brook 12-14: a quarantined file still runs in the gate; its failure is reported, never blocking.
    if (nonBlocking.includes(f.file)) { reported.push(f.file); rows.push(row(f, { ok: false })); print(`QUARANTINED ${f.file} failed (not blocking; tests/quarantine.json)`); continue; }
    const r = again(f.file) ? await one(f.file) : f;
    if (r.ok) { flaky.push(f.file); why[f.file] = failureLine(f.out, f.timedOut, f.ms); rows.push(row(r, { flaky: true })); print(`FLAKY ${f.file}: failed in the batch (${f.timedOut ? "timed out" : `${f.ms} ms`}), passed alone\n${tail(f.out)}`); continue; }
    if (r.timedOut) timedOut.push(f.file);
    failed.push(f.file); rows.push(row(f, { ok: false }));
    print(r.timedOut ? `FAIL ${f.file}: timed out after ${timeoutMs / 1000} s (a hang)` : `FAIL ${f.file} (${r.ms} ms)\n${tail(r.out)}`);
  }
  logTiming(rows, log);
  rmSync(tmp, { recursive: true, force: true });
  return { ok: !failed.length, failed, flaky, timedOut, reported, why, rows };
}
/** The end of a file's output, where its errors are. */
const tail = out => { const end = out.split("\n").filter(Boolean).slice(-40).join("\n"), r = replay(out); return !r || end.includes("seed:") ? end : `${r}\n${end}`; };
/** A failed property test: its seed and its shortest case (tests/helpers/props.mjs), so the run can be repeated. */
const replay = out => out.split("\n").map(l => l.trim()).filter(l => /^(\{ seed: |Counterexample: )/.test(l)).slice(0, 2).join(" ");
/** The line that says why a file failed: the first assertion or error message in its output. */
function failureLine(out = "", timedOut = false, ms = 0) {
  if (timedOut) return `timed out after ${Math.round(ms / 1000)} s`;
  const lines = out.split("\n").map(l => l.trim()).filter(Boolean);
  return (lines.find(l => /^(AssertionError|Error|TypeError|ReferenceError)\b|^error:|\bERR_[A-Z_]+\b/.test(l)) ?? lines.find(l => /^not ok\b|✖/.test(l)) ?? "failed").slice(0, 200) + (replay(out) && ` ${replay(out).slice(0, 400)}`);
}
