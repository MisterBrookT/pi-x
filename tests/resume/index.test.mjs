// @area background/subagents @speed commit
// A real Pi session reloaded mid-turn gets one resume prompt and continues (brook 11-05: a Phi reload left every
// busy session idle mid-task). Only the provider's replies are scripted.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piSession, say } from "../helpers/pi-session.mjs";
import registerResume, { MSG, RESUME_TEXT } from "../../plugins/resume/index.ts";

test("a session reloaded while busy resumes its task by itself; an idle one does not", { timeout: 30000 }, async t => {
  process.env.PHI_RESUME_DIR = mkdtempSync(join(tmpdir(), "phi-resume-"));
  t.after(() => { delete process.env.PHI_RESUME_DIR; });
  let release; const stuck = new Promise(r => { release = r; });
  const h = await piSession(t, async ({ index, signal }) => {
    if (index === 0) { await new Promise((r, j) => { stuck.then(r); signal?.addEventListener("abort", () => j(new Error("aborted"))); }); return say("never"); }
    return say("Continuing the x112 chain.");
  }, { extensions: [registerResume], tools: ["bash"] });
  const first = h.session.prompt("Run the x112 chain.");
  await h.until(() => h.requests.length === 1);
  // A reload/restart lands mid-turn. Pi 1.5.1+ refuses reload() during a run (Pi 1.5.2 bump, 2026-11-11), so send the
  // shutdown the dying runtime sends, let the old turn die, then reload for the fresh session_start.
  await h.session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
  await h.session.abort(); release(); await first.catch(() => {}); // the old turn dies with it
  await h.session.waitForIdle();
  await h.session.reload();
  await h.until(() => h.requests.length >= 2);
  await h.session.waitForIdle();
  const resumed = JSON.stringify(h.requests[1].messages);
  assert.ok(resumed.includes(RESUME_TEXT), "the resume prompt reached the model");
  assert.ok(resumed.includes("Run the x112 chain."), "with the original task in context");
  assert.equal(h.sm.getBranch().filter(e => e.type === "custom_message" && e.customType === MSG).length, 1);
  // Reload again while idle: no second resume.
  const n = h.requests.length;
  await h.session.reload();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(h.requests.length, n, "an idle session is not woken: " + JSON.stringify(h.requests.slice(n - 1).map(r => r.messages.at(-1))).slice(0, 600));
});
