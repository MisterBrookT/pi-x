// @area models @speed commit
// brook 2026-12-21 (bug B): "Switching to Auto/Neon mid-session dropped every harness tool ... a turn never runs with zero
// tools: if the tools aren't there, wait or fail that request so Auto moves on, rather than answer tool-less."
// A session on Opus with tools switches to Auto routed to Neon (antigravity-acp): a request with no tools is refused and
// Auto moves to Fable; a request with tools goes through and leaves one "agy-request" log row with its tool count.
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PI_SUBAGENT_PARENT_SESSION;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-agy-tools-"));
process.env.HOME = mkdtempSync(join(tmpdir(), "phi-agy-tools-home-"));
const bin = join(home, "agy"); writeFileSync(bin, "#!/bin/sh\nexit 0\n"); chmodSync(bin, 0o700); process.env.PHI_AGY = bin;
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-agy-tools-agent-"));
const NEON = "antigravity-acp/gemini-4-neon", FABLE = "phi-anthropic/claude-fable-5-2", OPUS = "phi-anthropic/claude-opus-5-5";
(await import("../helpers/auto-list.mjs")).setAutoList([NEON, FABLE, OPUS]);
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }] }));
writeFileSync(join(home, "auth.json"), "{}");
const { seed } = await import("../helpers/phi-state.mjs");
const { logClear, logRead } = await import("../../plugins/shared/phidb.ts");
const { default: register } = await import("../../plugins/account/chain.ts");
const { NO_TOOLS } = await import("../../plugins/account/agy-tools.ts");

const CATALOG = [NEON, FABLE, OPUS, "phi-auto/auto"].map(k => { const [provider, id] = k.split("/"); return { provider, id, name: k }; });
const opus = CATALOG.find(m => m.id === "claude-opus-5-5"), auto = CATALOG.at(-1);

function harness() {
	const h = {}; let vm;
	register({ on: (n, f) => { h[n] = f; }, registerVirtualModel: v => { vm = v; }, events: { on() {} }, getActiveTools: () => ["bash", "chat"], sendMessage() {}, setModel: async () => true });
	const ctx = { model: opus, sessionManager: { getSessionId: () => "s1" }, modelRegistry: { getAll: () => CATALOG, find: (p, id) => CATALOG.find(m => m.provider === p && m.id === id) } };
	const routed = async () => { const m = (await vm.route({}, ctx)).model; return `${m.provider}/${m.id}`; };
	return { h, ctx, routed };
}
const payload = tools => ({ model: "gemini-4-neon", messages: [], tools: tools.map(name => ({ name, description: "", parameters: {} })) });
/** What pi-agy-acp's streamPi does with a hook's replacement: reads `model` inside its try; a throw is the turn's error. */
const agyReads = r => { try { void r?.model; return undefined; } catch (e) { return e.message; } };

test("Auto on Neon with an empty tool list: refused with a clear error, logged, and Auto moves to Fable", async () => {
	logClear("route-event", home); logClear("agy-request", home); seed(home, "agy-usage", { checkedAt: Date.now(), left: 80 });
	const t = harness();
	t.ctx.model = auto; await t.h.before_agent_start({}, t.ctx);
	assert.equal(await t.routed(), NEON);
	const r = await t.h.before_provider_request({ payload: payload([]) }, t.ctx);
	assert.equal(agyReads(r), NO_TOOLS, "the request fails before agy sees it");
	t.h.turn_end({ message: { role: "assistant", stopReason: "error", errorMessage: NO_TOOLS, content: [] }, messageEntryId: "e1" }, t.ctx);
	const s = await t.h.agent_before_settle({ outcome: "error" }, t.ctx);
	assert.equal(s?.continue, true); assert.deepEqual(s.entries[1].data, { effective: FABLE });
	assert.equal(await t.routed(), FABLE);
	const rows = logRead("agy-request", 0, home).map(x => x.data);
	assert.equal(rows.length, 1); assert.equal(rows[0].tools, 0); assert.equal(rows[0].refused, true); assert.equal(rows[0].session, "s1"); assert.equal(rows[0].newConversation, true);
});

test("Auto on Neon with tools: the request goes through and the log names its tool count", async () => {
	logClear("route-event", home); logClear("agy-request", home);
	const t = harness();
	t.ctx.model = auto; await t.h.before_agent_start({}, t.ctx);
	assert.equal(await t.routed(), NEON);
	assert.equal(await t.h.before_provider_request({ payload: payload(["bash", "chat", "read"]) }, t.ctx), undefined);
	const [row] = logRead("agy-request", 0, home).map(x => x.data);
	assert.equal(row.tools, 3); assert.deepEqual(row.first, ["bash", "chat", "read"]); assert.equal(row.refused, undefined);
	assert.equal(await t.h.before_provider_request({ payload: payload(["bash"]) }, t.ctx), undefined);
	assert.equal(logRead("agy-request", 0, home).at(-1).data.newConversation, false);
});

test("a picked agy model with no tools shows the error; a non-agy request is untouched", async () => {
	logClear("agy-request", home);
	const t = harness();
	t.ctx.model = CATALOG[0];
	assert.equal(agyReads(await t.h.before_provider_request({ payload: payload([]) }, t.ctx)), NO_TOOLS);
	t.ctx.model = opus;
	assert.equal(await t.h.before_provider_request({ payload: { model: "x", tools: [] } }, t.ctx), undefined);
	assert.equal(logRead("agy-request", 0, home).length, 1);
});

// The real pi-agy-acp, pinned in devDependencies at the version settings.json loads (npm:pi-agy-acp@0.2.10): its streamPi
// turns the refusal into the turn's error. The guard relies on streamPi reading the hook's payload inside its try
// (pi-stream.ts:63); a package bump that changes that path fails this test in CI. Bump both pins together.
const pkg = fileURLToPath(new URL("../../node_modules/pi-agy-acp/src/pi-stream.ts", import.meta.url));
test("pi-agy-acp's streamPi reports the refusal as the turn's error", async () => {
	assert.ok(existsSync(pkg), "pi-agy-acp is a devDependency; npm ci installs it");
	const { createJiti } = await import("jiti"); const { streamPi } = await createJiti(import.meta.url).import(pkg);
	const { refusal } = await import("../../plugins/account/agy-tools.ts");
	let ran = false;
	const s = streamPi({ async *stream() { ran = true; } }, { id: "gemini-4-neon", api: "x", provider: NEON.split("/")[0] }, { messages: [] }, { onPayload: async () => refusal(NO_TOOLS) });
	let err; for await (const ev of s) if (ev.type === "error") err = ev.error;
	assert.equal(ran, false); assert.match(err.errorMessage, /no tools; refusing/);
});
