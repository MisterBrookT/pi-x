// @area chat @speed pr
// 2026-12-25 (MisterBrookT/my-agent-config#136, "prove it across a release flip"). Rule: a live session is on the chat board in
// every poll while its Pi restarts onto a new release; a session that quit leaves the board and stays off it.
// Two real Pis in a scratch tmux load the chat plugin from a scratch `live` link. The link moves to a second release; one Pi
// restarts, the other quits. The probe below restarts Pi the way phi's restartProcess does (PHI_RESTARTING=1, shutdown, execve
// on exit, the marker not passed on). phi's own restart path is NOT covered here: phi tests that one itself.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { board } from "../../plugins/chat/chat.ts";
import { testTmux, tmuxEnv } from "../helpers/tmux-socket.mjs";

const repo = join(import.meta.dirname, "../.."), POLL_MS = 10, WAIT_MS = 60_000;
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Listed after chat in the package, so its lines come after chat's own handler for the same event.
const PROBE = `import { appendFileSync, existsSync, realpathSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const image = globalThis.__image ??= crypto.randomUUID(); // one per process image: execve starts a new one
const marker = process.env.PHI_RESTARTING ?? null;
export default function (pi) {
	let timer;
	pi.on("session_start", (_e, ctx) => {
		const log = o => appendFileSync(join(ctx.cwd, "probe.jsonl"), JSON.stringify({ t: Date.now(), pid: process.pid, image, marker, root: dirname(realpathSync(fileURLToPath(import.meta.url))), ...o }) + "\\n");
		const asked = name => { const f = join(ctx.cwd, name); if (!existsSync(f)) return false; rmSync(f); return true; };
		pi.on("session_shutdown", e => { clearInterval(timer); log({ ev: "shutdown", reason: e.reason }); });
		timer = setInterval(() => {
			if (asked("restart")) {
				const env = { ...process.env }, args = [process.execPath, ...process.execArgv, process.argv[1], "--session", ctx.sessionManager.getSessionFile()];
				delete env.PHI_RESTARTING;
				process.once("exit", () => process.execve(process.execPath, args, env));
				process.env.PHI_RESTARTING = "1";
				ctx.shutdown();
			} else if (asked("quit")) ctx.shutdown();
		}, 50);
		log({ ev: "start" });
	});
}
`;

function scratch(t) {
	const { tmux } = testTmux(t); // its cleanup is registered first: the server goes before the processes and the folder
	const dir = mkdtempSync(join(tmpdir(), "flip-")), at = (...p) => join(dir, ...p), sessions = [];
	t.after(async () => {
		const pids = () => [...new Set(sessions.flatMap(s => s.events().map(e => e.pid)))].filter(alive);
		for (let i = 0; i < 40 && pids().length; i++) await delay(50);
		for (const pid of pids()) try { process.kill(pid, "SIGKILL"); } catch { /* ended meanwhile */ }
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});
	for (const name of ["old", "new"]) {
		const release = at("releases", name);
		for (const p of ["chat", "shared"]) cpSync(join(repo, "plugins", p), join(release, "plugins", p), { recursive: true });
		symlinkSync(join(repo, "node_modules"), join(release, "node_modules"));
		writeFileSync(join(release, "probe.mjs"), PROBE);
		writeFileSync(join(release, "package.json"), JSON.stringify({ name: "flip", type: "module", pi: { extensions: ["./plugins/chat/index.ts", "./probe.mjs"] } }));
	}
	const point = name => { symlinkSync(at("releases", name), at("next")); renameSync(at("next"), at("live")); };
	point("old");
	for (const d of ["agent", "phi", "chat"]) mkdirSync(at(d));
	writeFileSync(at("agent/settings.json"), JSON.stringify({ packages: [at("live")], quietStartup: true, radiusIntroShown: true, lastChangelogVersion: "999.0.0" }));
	// A bare environment: nothing of the session that runs this test (its chat folder, its subagent identity) gets in.
	const env = { ...tmuxEnv(), HOME: dir, TMPDIR: tmpdir(), TERM: "xterm-256color", PI_OFFLINE: "1", PI_CODING_AGENT_DIR: at("agent"), PHI_HOME: at("phi"), PHI_CHAT_DIR: at("chat") };
	const pi = name => {
		const cwd = at("w", name), file = at(`${name}.jsonl`), id = `flip-${name}`;
		mkdirSync(cwd, { recursive: true });
		writeFileSync(file, JSON.stringify({ type: "session", version: 3, id, timestamp: new Date().toISOString(), cwd }) + "\n");
		tmux("new-session", "-d", "-s", name, "-x", "120", "-y", "30", "-c", cwd,
			`exec env -i ${Object.entries(env).filter(([, v]) => v).map(([k, v]) => q(`${k}=${v}`)).join(" ")} ${q(process.execPath)} ${q(join(repo, "node_modules/.bin/pi"))} --session ${q(file)} 2>${q(at(`${name}.err`))}`);
		const session = { name, id, ask: what => writeFileSync(join(cwd, what), ""),
			events: () => existsSync(join(cwd, "probe.jsonl")) ? readFileSync(join(cwd, "probe.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)) : [],
			trouble: () => { let screen = "(no pane)"; try { screen = tmux("capture-pane", "-p", "-t", name); } catch { /* it ended */ } return `${name}\n${screen}\n${readFileSync(at(`${name}.err`), "utf8").slice(-1500)}`; } };
		sessions.push(session);
		return session;
	};
	const until = async (what, cond) => {
		for (const end = Date.now() + WAIT_MS; !cond(); await delay(20)) if (Date.now() > end) throw new Error(`timed out waiting until ${what}\n${sessions.map(s => s.trouble()).join("\n")}`);
	};
	return { root: at("chat"), pi, until, flip: () => point("new") };
}

test("a session that restarts across a release flip is on the board in every poll; one that quit is gone", async t => {
	const { root, pi, until, flip } = scratch(t), polls = [];
	const stays = pi("stays"), ends = pi("ends"), starts = s => s.events().filter(e => e.ev === "start");
	const on = (poll, s) => poll.rows.some(p => p.name === s.name && p.session === s.id);
	await until("both Pis run", () => starts(stays).length && starts(ends).length);
	assert.deepEqual(board(root).map(p => p.name), ["ends", "stays"], "both are on the board before the flip");

	const poll = () => polls.push({ t: Date.now(), rows: board(root) });
	poll();
	const timer = setInterval(poll, POLL_MS);
	t.after(() => clearInterval(timer));
	flip();
	stays.ask("restart"); ends.ask("quit");
	await until("one restarted and the other's process ended", () => starts(stays).length > 1 && !alive(starts(ends)[0].pid));
	const settled = Date.now();
	await delay(500);
	clearInterval(timer); poll();

	// The restart really happened: the same pid runs a new process image, from the new release, without the marker.
	const [before, after] = starts(stays), down = stays.events().find(e => e.ev === "shutdown");
	assert.equal(starts(stays).length, 2);
	assert.equal(after.pid, before.pid);
	assert.notEqual(after.image, before.image, "a new process image");
	assert.match(before.root, /\/releases\/old$/); assert.match(after.root, /\/releases\/new$/);
	assert.equal(after.marker, null, "the new process does not inherit PHI_RESTARTING");
	const during = polls.filter(p => p.t > down.t && p.t < after.t);
	assert.ok(during.length > 5, `the board was polled while Pi was down (${during.length} polls in ${after.t - down.t} ms)`);

	const missing = polls.filter(p => !on(p, stays));
	assert.equal(missing.length, 0, `the restarting session was missing from ${missing.length} of ${polls.length} polls, for ${missing.length ? missing.at(-1).t - missing[0].t : 0} ms`);

	assert.ok(on(polls[0], ends));
	assert.deepEqual(ends.events().map(e => e.ev), ["start", "shutdown"], "the other one quit and did not come back");
	const later = polls.filter(p => p.t > settled);
	assert.ok(later.length > 5);
	assert.equal(later.filter(p => on(p, ends)).length, 0, "the session that quit is off the board");
	t.diagnostic(`${polls.length} polls, ${during.length} while Pi was down for ${after.t - down.t} ms`);
});
