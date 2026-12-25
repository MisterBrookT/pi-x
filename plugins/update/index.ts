// pi-x's own versions (scripts/update.mjs), seen from a session:
// 1. ~/.pix/run/<pid>.json names the folder this process runs from, so an update never deletes a version in use.
// 2. When ~/.pix/live moved on, a free terminal session restarts itself on the same session file, same terminal.
// A restart, not /reload: Node never frees the old modules, and a fresh process loads the newest phi as well. phi does the same
// for its own link, so whoever asks first leaves a note and the other side does not ask too.
import { existsSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { backgroundState } from "../shared/background-state.ts";
import { quietly } from "../shared/host-services.ts";
import { openQuestions } from "../shared/open-questions.ts";
import { interval, stopInterval } from "../shared/timers.ts";

const TRIED = "PIX_UPDATE_TRIED", TICK = "pix-update", TICK_MS = 30_000, QUIET_MS = 120_000;
/** Shared with phi: when a reload was asked for in this process. It counts for QUIET_MS. */
const ASKED = Symbol.for("pi.reload-asked"), OPEN = Symbol.for("pix.run-file.sessions");
const shared = globalThis as unknown as { [ASKED]?: number; [OPEN]?: Set<object> };
const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
/** The folder this code was loaded from, taken once: the link may move later. */
const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../.."));

export interface UpdateOptions { home?: string; root?: string; now?: () => number; restart?: (ctx: ExtensionContext, file: string) => void }

/** A fresh Pi on `file`: same process id, terminal and node flags. Launch flags and the launch prompt already ran once. */
function restartOn(ctx: ExtensionContext, file: string): void {
	const env = { ...process.env };
	delete env.PHI_RESTARTING;
	process.once("exit", quietly(() => process.execve?.(process.execPath, [process.execPath, ...process.execArgv, process.argv[1]!, "--session", file], env)));
	// Plugins read this at shutdown: the session comes right back.
	process.env.PHI_RESTARTING = "1";
	ctx.shutdown();
}

export default function update(pi: ExtensionAPI, o: UpdateOptions = {}) {
	const home = o.home ?? process.env.PIX_HOME ?? join(homedir(), ".pix"), root = o.root ?? ROOT, now = o.now ?? Date.now;
	// Only code that runs from a version folder takes part; a checkout or an npm install does not.
	if (dirname(root) !== real(join(home, "releases"))) return;
	const self = {}, open = shared[OPEN] ??= new Set(), record = join(home, "run", `${process.pid}.json`);
	let moved: string | undefined, since = 0, ticking = false;

	const free = (ctx: ExtensionContext) => {
		const s = backgroundState(pi);
		return ctx.isIdle() && !ctx.hasPendingMessages() && !openQuestions().length && !ctx.ui.getEditorText().trim() && !s.running && !s.subagents;
	};
	const tick = (ctx: ExtensionContext) => {
		const live = real(join(home, "live"));
		if (!live || live === root) { moved = undefined; return; }
		if (live !== moved) { moved = live; since = now(); return; }
		if (now() - since < QUIET_MS || now() - (shared[ASKED] ?? -Infinity) < QUIET_MS || !free(ctx)) return;
		// A Pi whose settings name one version folder comes back unchanged: each move is tried once (the environment survives a restart).
		const move = `${root} ${live}`;
		if (process.env[TRIED] === move) return;
		const file = ctx.sessionManager.getSessionFile();
		if (!file || !existsSync(file)) return; // nothing said yet, so nothing to come back to
		shared[ASKED] = now(); process.env[TRIED] = move;
		(o.restart ?? restartOn)(ctx, file);
	};

	pi.on("session_start", (_e, ctx) => {
		// A helper inside its parent's process neither rewrites nor removes the parent's record.
		open.delete(self);
		const main = ctx.mode !== "print" || open.size === 0;
		open.add(self);
		if (!main) return;
		try { mkdirSync(dirname(record), { recursive: true }); writeFileSync(record, JSON.stringify({ pid: process.pid, root, name: pi.getSessionName() ?? "" })); } catch { /* the next start writes it */ }
		if (ctx.mode !== "tui" || typeof process.execve !== "function") return;
		ticking = true;
		interval(TICK, () => tick(ctx), TICK_MS, pi);
	});
	pi.on("session_shutdown", (e, ctx) => {
		open.delete(self);
		if (ticking) { ticking = false; stopInterval(TICK); }
		if (e.reason !== "quit" || process.env.PHI_RESTARTING === "1" || (ctx.mode === "print" && open.size > 0)) return;
		try { unlinkSync(record); } catch { /* already gone */ }
	});
}
