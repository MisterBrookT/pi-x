// brook 2026-11-30 (testing.md rule 3, tests are hermetic): preloaded (`node --import`) into every test process, by
// scripts/test-run.mjs (PR gate) and scripts/ratchet.mjs (nightly full suite) alike. A TCP connect to anything but loopback
// fails with code EHERMETIC; unix sockets pass.
// brook 2026-12-17 ("one preload, one path"): the full suite is one `node --test` whose --import reaches every file, so the
// @real rule lives here: a test file tagged @real in its first 5 lines gets none of this (real HOME, real network).
import net from "node:net";
import { readFileSync as readHead } from "node:fs";

const realFile = (() => { try { return /@real\b/.test(readHead(process.argv[1], "utf8").split("\n").slice(0, 5).join("\n")); } catch { return false; } })();

// brook 2026-12-16 (testing.md rule 2): HOME, Pi's agent dir (PI_CODING_AGENT_DIR, read by Pi's getAgentDir) and PHI_HOME
// all point into ONE fresh temp dir per test process, so no test sees this Mac's ~/.pi, ~/.phi, logins or Pi settings.
// A HOME other than the user's (a parent test process's temp home, or one a test set for its child) is kept; only the unset
// dirs are filled in under it. Files tagged @real skip this preload.
if (!realFile) {
  const { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } = await import("node:fs");
  const { tmpdir, homedir, userInfo } = await import("node:os");
  if (!process.env.HOME || process.env.HOME.replace(/\/$/, "") === userInfo().homedir) {
    // Installed tools found through HOME stay found: Playwright's browser cache is a download, not user data.
    process.env.PLAYWRIGHT_BROWSERS_PATH ??= process.platform === "darwin" ? `${homedir()}/Library/Caches/ms-playwright` : `${homedir()}/.cache/ms-playwright`;
    // tools 2026-12-24: the temp folder is this process's own too (children inherit it), so what a test leaves there goes with
    // it. Short name: a unix socket path on macOS has at most 103 characters. jiti's compile cache stays the shared one: a
    // link, which the removal below does not follow.
    // Under a runner it sits in the run's root; a file run by hand makes a root of its own (scripts/test-temp.mjs).
    const { inTestRoot, makeTestRoot } = await import("../../scripts/test-temp.mjs"), shared = tmpdir(), inside = inTestRoot(shared);
    const own = inside ? mkdtempSync(`${shared}/t-`) : makeTestRoot(shared);
    if (inside) { mkdirSync(`${shared}/jiti`, { recursive: true }); symlinkSync(`${shared}/jiti`, `${own}/jiti`); }
    process.env.TMPDIR = own;
    const home = `${own}/h`; mkdirSync(home, { mode: 0o700 });
    writeFileSync(`${home}/.gitconfig`, "[user]\n\tname = phi test\n\temail = test@phi.invalid\n[init]\n\tdefaultBranch = main\n");
    Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: `${home}/.pi/agent`, PHI_HOME: `${home}/.phi` });
    delete process.env.PIX_HOME; // then it is ~/.pix of this home
    // brook 2026-12-18: the process that made them removes them on exit (47.5k leaked homes had piled up in TMPDIR).
    if (inside) process.on("exit", () => { try { rmSync(own, { recursive: true, force: true, maxRetries: 2 }); } catch {} });
  }
  const home = process.env.HOME;
  process.env.PI_CODING_AGENT_DIR ??= `${home}/.pi/agent`; process.env.PHI_HOME ??= `${home}/.phi`;
  mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true }); mkdirSync(process.env.PHI_HOME, { recursive: true });
  // brook 2026-12-19: a terminal host waits 2 min for a crashed hub to come back; a test's host left by a hub that never
  // quit goes within 3 s instead (lead 12-11: no term-host left behind).
  process.env.PHI_TERM_ORPHAN_GRACE_MS ??= "3000";
  // phi-personal 2026-12-25: a usage test ran brook's real `agy` 3 times (found in /opt/homebrew/bin). Empty = not installed.
  process.env.PHI_AGY ??= "";
  // brook 2026-12-24 (a test's cleanup stopped the live tmux server, 14 sessions): see tmux-guard.mjs.
  (await import("./tmux-guard.mjs")).guardTmux();
}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+|0\.0\.0\.0)$/i;
const target = args => {
  const a = args[0];
  if (Array.isArray(a)) return target(a);
  if (a && typeof a === "object") return a.path ? null : { host: a.host ?? "localhost", port: a.port };
  if (typeof a === "string" && !/^\d+$/.test(a)) return null; // unix socket path
  return { host: typeof args[1] === "string" ? args[1] : "localhost", port: a };
};
const connect = net.Socket.prototype.connect;
if (!realFile) net.Socket.prototype.connect = function (...args) {
  const t = target(args);
  if (t && !LOOPBACK.test(String(t.host).replace(/^\[|\]$/g, ""))) {
    const e = Object.assign(new Error(`EHERMETIC: tests may not reach ${t.host}:${t.port} (loopback only; tag the file @nightly for real network)`), { code: "EHERMETIC" });
    process.nextTick(() => this.destroy(e));
    return this;
  }
  return connect.apply(this, args);
};

// brook 2026-12-14 (orphaned tests): four `node --test` runs of a test whose read loop spun on a closed stream lived 14 h at
// ~50% CPU; a starved event loop never runs --test-timeout, and their caller had died. So each test process gets a tiny
// out-of-process watchdog (one `sh`, a few `ps` per tick) that kills it when its runner or the runner's caller is gone, or
// when it has run past PHI_TEST_MAX_MS (default 30 min, far above the 180 s hang timeout). Tick: PHI_TEST_WATCH_MS (5 s).
const ARMED = Symbol.for("phi.test.watchdog");
if (!realFile && !globalThis[ARMED] && process.platform !== "win32") {
  globalThis[ARMED] = true;
  const { spawn } = await import("node:child_process");
  const step = Math.max(50, Number(process.env.PHI_TEST_WATCH_MS) || 5000), cap = Number(process.env.PHI_TEST_MAX_MS) || 30 * 60_000;
  // T = this test process, P = its parent (the node --test runner when NODE_TEST_CONTEXT is set), G = P's parent (the caller).
  // One `ps` per tick; a start time (lstart) pins each pid, so a reused pid is never killed.
  const script = `T=$1 P=$2 CAP=$3 STEP=$4 NAP=$5 RUNNER=$6 n=0 G=
look() { TP= TS= PP= PS=; while read -r pid ppid st; do [ "$pid" = "$T" ] && TP=$ppid TS=$st; [ "$pid" = "$P" ] && PP=$ppid PS=$st; done <<END
$(ps -o pid=,ppid=,lstart= -p "$T,$P" 2>/dev/null)
END
}
look; ST=$TS SP=$PS G=$PP
[ -n "$ST" ] || exit 0
while :; do
  sleep "$NAP"; n=$((n + STEP)); look
  [ "$TS" = "$ST" ] || exit 0
  if [ "$TP" != "$P" ]; then kill -9 "$T"; exit 0; fi
  if [ "$RUNNER" = 1 ] && [ "$PP" != "$G" ]; then kill -9 "$T"; [ "$PS" = "$SP" ] && kill -9 "$P"; exit 0; fi
  if [ "$n" -ge "$CAP" ]; then kill -9 "$T"; exit 0; fi
done`;
  try {
    spawn("sh", ["-c", script, "watchdog", String(process.pid), String(process.ppid), String(cap), String(step), String(step / 1000), process.env.NODE_TEST_CONTEXT ? "1" : "0"], { detached: true, stdio: "ignore" }).unref();
  } catch {}
}
