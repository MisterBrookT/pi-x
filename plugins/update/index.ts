// pi-x's own versions (scripts/update.mjs), seen from a session:
// 1. ~/.pix/run/<pid>.json names the folder this process runs from, so an update never deletes a version in use.
// 2. When ~/.pix/live moved on, a terminal session takes the new version by itself, as `knobs.update.reload` says (config.ts).
// A restart, not /reload: Node never frees the old modules, and a fresh process loads the newest phi as well. Only a session with
// running jobs or helpers reloads in place, because a restart would end them. phi does the same
// for its own link, so whoever asks first leaves a note and the other side does not ask too.
import { existsSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { markResume } from "../resume/index.ts";
import { backgroundState } from "../shared/background-state.ts";
import { readKnobs } from "../shared/config.ts";
import { quietly } from "../shared/host-services.ts";
import { openQuestions } from "../shared/open-questions.ts";
import { passSubagentOwner } from "../shared/subagent-owner.ts";
import { interval, stopInterval } from "../shared/timers.ts";
import type { UpdateKnobs } from "./config.ts";
import { noteAllOn } from "./times.ts";

const TRIED = "PIX_UPDATE_TRIED", DRAFT = "PIX_UPDATE_DRAFT", TICK = "pix-update", TICK_MS = 8_000;
/** The link must stay put this long, so two merges in a row make one reload. phi waits as long for its own link. */
const WAIT_MS = 15_000;
/** Shared with phi: when a reload was asked for in this process. It counts for ASKED_MS. */
const ASKED_MS = 120_000;
const ASKED = Symbol.for("pi.reload-asked"), OPEN = Symbol.for("pix.run-file.sessions");
const shared = globalThis as unknown as { [ASKED]?: number; [OPEN]?: Set<object> };
const real = (path: string) => { try { return realpathSync(path); } catch { return undefined; } };
/** The folder this code was loaded from, taken once: the link may move later. */
const ROOT = realpathSync(join(dirname(fileURLToPath(import.meta.url)), "../.."));

export interface UpdateOptions { home?: string; root?: string; now?: () => number; restart?: (ctx: ExtensionContext, file: string) => void; mode?: () => UpdateKnobs["reload"] }

/** A fresh Pi on `file`: same process id, terminal and node flags. Launch flags and the launch prompt already ran once. */
function restartOn(ctx: ExtensionContext, file: string): void {
	const env = { ...process.env };
	delete env.PHI_RESTARTING;
	passSubagentOwner(env);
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
	let moved: string | undefined, since = 0, ticking = false, inTurn = false, row: Record<string, unknown> = {};
	/** Renamed into place: other sessions read this file at any moment. */
	const save = () => { writeFileSync(`${record}.new`, JSON.stringify(row)); renameSync(`${record}.new`, record); };

	const mode = o.mode ?? (() => readKnobs().update.reload);
	const working = () => { const s = backgroundState(pi); return !!s.running || !!s.subagents; };
	/** Work that a restart would end: helpers, and a job that still waits for its slot. */
	const ends = () => { const s = backgroundState(pi); return s.running > (s.kept ?? 0) || !!s.subagents; };
	/** Nothing brook or the agent would lose. A question holds every mode: its answer would be cancelled. So does a message that waits. */
	const ready = (ctx: ExtensionContext, how: UpdateKnobs["reload"]) => {
		if (openQuestions().length || ctx.hasPendingMessages()) return false;
		// Busy without a turn is a compaction: it cannot be continued, so it ends first.
		if (how === "now") return ctx.isIdle() || inTurn;
		return ctx.isIdle() && !ctx.ui.getEditorText().trim() && !working();
	};
	const tick = (ctx: ExtensionContext) => {
		const live = real(join(home, "live")), how = mode();
		// Health does not call a session old while something holds its move.
		const held = how !== "off" && !ready(ctx, how);
		if (held !== !!row.held) { row = { ...row, held }; quietly(save)(); }
		if (!live || live === root || how === "off") { moved = undefined; return; }
		if (live !== moved) { moved = live; since = now(); return; }
		if (now() - since < WAIT_MS || now() - (shared[ASKED] ?? -Infinity) < ASKED_MS || !ready(ctx, how)) return;
		// A Pi whose settings name one version folder comes back unchanged: each move is tried once (the environment survives a restart).
		const move = `${root} ${live}`;
		if (process.env[TRIED] === move) return;
		const file = ctx.sessionManager.getSessionFile();
		if (!file || !existsSync(file)) return; // nothing said yet, so nothing to come back to
		shared[ASKED] = now(); process.env[TRIED] = move;
		// Only a command may wait for the turn to stop and reload in place.
		pi.sendUserMessage("/pix reload", { expandPromptTemplates: true });
	};
	const reload = async (ctx: ExtensionCommandContext) => {
		const cut = inTurn, draft = ctx.ui.getEditorText(), file = ctx.sessionManager.getSessionFile();
		if (cut) { ctx.abort(); await ctx.waitForIdle(); markResume(ctx.sessionManager.getSessionId(), "update"); }
		if (draft.trim()) process.env[DRAFT] = draft;
		if (ends() || !file || !existsSync(file) || typeof process.execve !== "function") await ctx.reload();
		else (o.restart ?? restartOn)(ctx, file);
	};
	const restoreDraft = (ctx: ExtensionContext) => {
		const draft = process.env[DRAFT];
		if (!draft) return;
		delete process.env[DRAFT];
		if (!ctx.ui.getEditorText().trim()) ctx.ui.setEditorText(draft);
	};

	pi.registerCommand("pix", {
		description: "pix reload: take the installed version now; a running turn continues after it",
		handler: async (args, ctx) => {
			if (args.trim() !== "reload") return ctx.ui.notify("Use: /pix reload", "info");
			if (openQuestions().length) return ctx.ui.notify("Answer the open question first.", "warning");
			await reload(ctx);
		},
	});
	pi.on("agent_start", () => { inTurn = true; });
	pi.on("agent_end", () => { inTurn = false; });
	pi.on("session_start", (_e, ctx) => {
		// A helper inside its parent's process neither rewrites nor removes the parent's record.
		open.delete(self);
		const main = ctx.mode !== "print" || open.size === 0;
		open.add(self);
		if (!main) return;
		try { mkdirSync(dirname(record), { recursive: true }); row = { pid: process.pid, root, pi: VERSION, name: pi.getSessionName() ?? "", loadedAt: now(), ...(process.env.PI_SUBAGENT_CHILD === "1" ? { child: true } : {}) }; save(); noteAllOn(home); } catch { /* the next start writes it */ }
		if (ctx.mode !== "tui" || typeof process.execve !== "function") return;
		restoreDraft(ctx);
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
