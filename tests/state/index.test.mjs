// @area health @speed commit
// The state plugin writes session events (with model) into the state event log, through the real Pi event names.
import { hostEvents } from "../helpers/host-events.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("session events with model land in the log; folding gives model and status", async () => {
	process.env.STATE_EVENTS = mkdtempSync(join(tmpdir(), "state-"));
	const { sessions } = await import("../../state/index.ts");
	const plugin = (await import("../../plugins/state/index.ts")).default;
	const h = {}, pi = { events: hostEvents(), on: (n, f) => { (h[n] ??= []).push(f); }, getSessionName: () => "phi" };
	plugin(pi);
	const ctx = { cwd: "/w/phi", model: { id: "claude-opus-4-6", provider: "phi-anthropic" }, sessionManager: { getSessionId: () => "sess-1" } };
	const fire = (n, e = {}) => h[n].forEach(f => f({ type: n, ...e }, ctx));
	fire("session_start"); fire("agent_start");
	let s = sessions()["sess-1"];
	assert.equal(s.status, "busy"); assert.equal(s.model, "claude-opus-4-6"); assert.equal(s.name, "phi"); assert.equal(s.cwd, "/w/phi");
	fire("model_select", { model: { id: "gpt-5.5", provider: "phi-codex" }, source: "set" }); fire("agent_end");
	s = sessions()["sess-1"];
	assert.equal(s.status, "idle"); assert.equal(s.model, "gpt-5.5"); assert.equal(s.provider, "phi-codex");
	fire("turn_end", { message: { role: "assistant", model: "gpt-5.5", provider: "phi-codex" } });
	fire("turn_end", { message: { role: "assistant", model: "claude-opus-4-6", provider: "phi-anthropic" } });
	fire("turn_end", { message: { role: "assistant", model: "claude-opus-4-6", provider: "phi-anthropic" } });
	assert.equal(sessions()["sess-1"].model, "claude-opus-4-6", "an alias selection is replaced by the model that answered");
	const { read } = await import("../../state/index.ts");
	assert.equal(read("session", "sess-1").filter(e => e.event === "model").length, 2, "only changes are events");
	fire("session_shutdown");
	assert.equal(sessions()["sess-1"].status, "ended");
});

test("a writer failure never throws into Pi", async () => {
	const plugin = (await import("../../plugins/state/index.ts")).default;
	const h = {}; plugin({ on: (n, f) => { (h[n] ??= []).push(f); } }, { emit: () => { throw new Error("disk full"); } });
	assert.doesNotThrow(() => { h.session_start[0]({}, { sessionManager: { getSessionId: () => "x" } }); h.agent_start[0]({}); });
});

// brook 2026-12-11 (plan): "worker sessions nest under the session that started them in the new page's sidebar."
// Rule: `started` names the parent: a helper's run folder, else PI_SESSION_ID inherited from the starting session's bash
// tool (the same rule as the base's plugins/core/session-parent.ts); a session's own id is never its parent.
test("started names the parent: helper path first, else the inherited PI_SESSION_ID, never its own id", async () => {
	process.env.STATE_EVENTS = mkdtempSync(join(tmpdir(), "state-"));
	const { read } = await import("../../state/index.ts");
	const plugin = (await import("../../plugins/state/index.ts")).default;
	const start = (id, file, env) => {
		const saved = process.env.PI_SESSION_ID;
		if (env === undefined) delete process.env.PI_SESSION_ID; else process.env.PI_SESSION_ID = env;
		try { const h = {}; plugin({ events: hostEvents(), on: (n, f) => { (h[n] ??= []).push(f); } }); h.session_start[0]({}, { sessionManager: { getSessionId: () => id, getSessionFile: () => file } }); }
		finally { if (saved === undefined) delete process.env.PI_SESSION_ID; else process.env.PI_SESSION_ID = saved; }
		return read("session", id).find(e => e.event === "started");
	};
	assert.equal(start("w1", "/s/--w--/x_w1.jsonl", "lead").parent, "lead", "a worker started from a session's bash tool");
	assert.equal(start("w2", "/s/--w--/x_w2.jsonl", "w2").parent, undefined, "its own id is no parent");
	assert.equal(start("w3", "/s/--w--/x_w3.jsonl", undefined).parent, undefined);
	const h = start("w4", "/s/--w--/2026-12-06T12-33-57-575Z_lead-2/be685260-8250-439d-8a8f-03fd5366ea55/run-1/session.jsonl", "other");
	assert.equal(h.parent, "lead-2", "the helper path wins");
	assert.equal(h.child, 1);
});

// brook 2026-12-24: "sessions in Phi.app's sidebar come and go." A restart onto a new release (PHI_RESTARTING, same pid) and a
// /reload wrote `ended`, so the terminal host hid a live session until it was back (545 times in 3 days, median 9.4 s).
// Rule: only a real quit writes `ended`; a reload or restart writes `reload`, and `idle` when it cut a turn off.
test("a reload or a restart in the same process never ends the session; a real quit does", async () => {
	process.env.STATE_EVENTS = mkdtempSync(join(tmpdir(), "state-"));
	const { read, sessions } = await import("../../state/index.ts");
	const plugin = (await import("../../plugins/state/index.ts")).default;
	const stop = (id, reason, restarting, busy) => {
		const saved = process.env.PHI_RESTARTING;
		if (restarting) process.env.PHI_RESTARTING = "1"; else delete process.env.PHI_RESTARTING;
		try {
			const h = {}, ctx = { sessionManager: { getSessionId: () => id } };
			plugin({ events: hostEvents(), on: (n, f) => { (h[n] ??= []).push(f); } });
			h.session_start[0]({ reason: "startup" }, ctx); if (busy) h.agent_start[0]({}, ctx);
			h.session_shutdown[0]({ reason }, ctx);
		} finally { if (saved === undefined) delete process.env.PHI_RESTARTING; else process.env.PHI_RESTARTING = saved; }
		return read("session", id).map(e => e.event);
	};
	assert.deepEqual(stop("r1", "reload", false, false), ["started", "reload"]);
	assert.deepEqual(stop("r2", "quit", true, false), ["started", "reload"], "a restart onto a new release");
	assert.deepEqual(stop("r3", "quit", true, true), ["started", "busy", "idle", "reload"], "a cut-off turn does not stay busy");
	assert.equal(read("session", "r3").find(e => e.event === "reload").midTurn, true);
	assert.equal(sessions().r3.status, "idle");
	assert.deepEqual(stop("q1", "quit", false, false), ["started", "ended"], "a real quit still ends it");
});
