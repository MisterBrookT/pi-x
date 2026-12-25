// Resume after reload (brook 11-05): a Phi reload or Pi restart that lands mid-turn left every busy session idle,
// so chains (watch-together, x112) stalled. On shutdown a busy session writes a marker; when the same session starts
// again (reload, or the process restarted on that session) within RESUME_MS it gets one resume prompt.
import { quietly } from "../shared/host-services.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const MSG = "phi-resume";
const RESUME_MS = 30 * 60_000;
export const RESUME_TEXT = "You were reloaded mid-turn. Continue your last task from where it stopped: check what already finished (files, jobs, chat), then carry on. If it was already done, say so in one line.";
const resumeDir = () => process.env.PHI_RESUME_DIR ?? join(homedir(), ".pi/agent/phi-resume");
const markerPath = (id: string) => join(resumeDir(), `${id.replace(/[^\w.-]/g, "_")}.json`);

/** The session `id` was stopped mid-turn: its next start continues the turn. */
export function markResume(id: string, reason: string, at = Date.now()): void {
  try { mkdirSync(resumeDir(), { recursive: true }); const p = markerPath(id), tmp = `${p}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify({ at, reason })); renameSync(tmp, p); } catch {}
}

export default function resume(pi: ExtensionAPI, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  let busy = false;
  pi.on("agent_start", () => { busy = true; });
  pi.on("agent_end", () => { busy = false; });
  pi.on("session_shutdown", (e: any, ctx: any) => {
    const id = ctx?.sessionManager?.getSessionId?.(); if (!id) return;
    // agent_start..agent_end only: ctx.isIdle() stays false for a moment after a turn settles.
    const working = busy;
    // brook quitting on purpose (quit from the Mac) is not a reload; Pi restarts by tooling come back as a new process.
    if (!working || e?.reason === "new" || e?.reason === "fork") return;
    markResume(id, e?.reason ?? "", now());
  });
  pi.on("session_start", (_e: any, ctx: any) => {
    busy = false;
    const id = ctx?.sessionManager?.getSessionId?.(); if (!id) return;
    let m: { at: number } | undefined;
    try { m = JSON.parse(readFileSync(markerPath(id), "utf8")); } catch { return; }
    try { rmSync(markerPath(id), { force: true }); } catch {}
    if (!m || now() - Number(m.at) > RESUME_MS) return;
    // A custom message, not brook's input: health hours treat it like other agent wake-ups.
    setTimeout(quietly(() => pi.sendMessage({ customType: MSG, display: true, content: RESUME_TEXT, details: { text: RESUME_TEXT } }, { triggerTurn: true, deliverAs: "followUp" }), pi), 0);
  });
}
