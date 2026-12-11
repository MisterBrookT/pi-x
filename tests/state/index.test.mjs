// @area health @speed commit
// The state plugin writes session events (with model) into the state event log, through the real Pi event names.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("session events with model land in the log; folding gives model and status", async () => {
	process.env.STATE_EVENTS = mkdtempSync(join(tmpdir(), "state-"));
	const { sessions } = await import("../../state/index.ts");
	const plugin = (await import("../../plugins/state/index.ts")).default;
	const h = {}, pi = { on: (n, f) => { (h[n] ??= []).push(f); }, getSessionName: () => "phi" };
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
