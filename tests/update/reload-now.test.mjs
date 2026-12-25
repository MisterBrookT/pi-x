// @area tools @speed commit
// brook 2026-12-25: "now" stops the turn, reloads, and the turn goes on by itself. A real Pi session; only the model is scripted.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { piSession, say } from "../helpers/pi-session.mjs";
import resume, { RESUME_TEXT } from "../../plugins/resume/index.ts";
import update from "../../plugins/update/index.ts";

test("/pix reload in the middle of a turn: one reload, one continuation, the task still in context", { timeout: 120_000 }, async t => {
	const home = realpathSync(mkdtempSync(join(tmpdir(), "pix-now-"))), root = join(home, "releases/v1"); mkdirSync(root, { recursive: true });
	process.env.PHI_RESUME_DIR = join(home, "resume"); t.after(() => { delete process.env.PHI_RESUME_DIR; });
	let starts = 0;
	const h = await piSession(t, async ({ index, signal }) => {
		if (index === 0) await new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("aborted"))));
		return say("Going on.");
	}, { extensions: [pi => { pi.on("session_start", () => { starts++; }); }, resume, pi => update(pi, { home, root })] });
	// The terminal gives commands these two; the test session has no terminal.
	await h.session.bindExtensions({ commandContextActions: { waitForIdle: () => h.session.waitForIdle(), reload: () => h.session.reload() } });
	const first = h.session.prompt("Count the files."); await h.until(() => h.requests.length === 1);
	const before = starts; await h.session.prompt("/pix reload"); await first.catch(() => {});
	await h.until(() => h.requests.length === 2); await h.session.waitForIdle(); await new Promise(r => setTimeout(r, 300));
	assert.equal(starts, before + 1); assert.equal(h.requests.length, 2, "continued once");
	const sent = JSON.stringify(h.requests[1].messages); assert.ok(sent.includes(RESUME_TEXT)); assert.ok(sent.includes("Count the files."));
});
