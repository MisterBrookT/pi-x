// @area job/subagents @speed commit
// tools 2026-12-25: "with phi and you assigned and live in `session list`, `check minutes=45` says 'Nothing open to check
// on'. With a background job open it works." Pi gives each plugin its own `pi.events` object over one bus, so the job plugin
// (which owns `check`) and the session plugin each had a clock. Loaded here by Pi's own loader, as in a real session.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import job from "../../plugins/job/index.ts";
import session from "../../plugins/session/index.ts";

for (const order of ["job first", "session first"]) test(`check covers an assigned session with no job open (${order})`, async t => {
	const dir = mkdtempSync(join(tmpdir(), "pix-one-clock-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const work = pi => session(pi, { board: () => [{ name: "phi" }], desk: () => undefined, send() {}, spawn: async () => {} });
	const loader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager: SettingsManager.inMemory(), noExtensions: true,
		extensionFactories: order === "job first" ? [job, work] : [work, job] });
	await loader.reload();
	const { extensions, errors, runtime } = loader.getExtensions();
	assert.deepEqual(errors, []);
	runtime.appendEntry = () => {}; runtime.getSessionName = () => "desk";
	const tool = name => extensions.map(e => e.tools.get(name)).find(Boolean).definition;
	const ctx = { cwd: dir, hasUI: false, sessionManager: { getSessionId: () => "s", getSessionName: () => "desk", getEntries: () => [], getBranch: () => [] } };
	const check = () => tool("check").execute("c", { minutes: 45 }, undefined, undefined, ctx);
	await assert.rejects(check(), /Nothing open/);
	await tool("session").execute("a", { action: "assign", name: "phi", task: "fix the tab" }, undefined, undefined, ctx);
	assert.match((await check()).content[0].text, /Next check at/);
	await tool("session").execute("d", { action: "drop", name: "phi" }, undefined, undefined, ctx);
	await assert.rejects(check(), /Nothing open/);
});
