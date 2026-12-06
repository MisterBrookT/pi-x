// @area models @speed commit
// @passes-on-base dropped the removed account pin env; behavior unchanged
// brook 11-09 (4u): "remove the phone per-session account pin entirely: one route, one account. Keep the footer
// account label and stream.ts recording which account was used (those show facts, not choices). Codex per-session
// accounts: same rule, so the route picks the account."
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phiState } from "../helpers/phi-state.mjs";
delete process.env.PI_SUBAGENT_PARENT_SESSION; // a subagent caller's parent id would route these requests as that seat (brook 11-20)
const H = mkdtempSync(join(tmpdir(), "phi-nopick-"));
process.env.PHI_HOME = H;
const prof = join(H, "claude-b"); mkdirSync(prof); writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "t" } }));
const cx = id => { const d = join(H, `codex-${id}`); mkdirSync(d); writeFileSync(join(d, "auth.json"), "{}"); return d; };
const ax = cx("ax"), bx = cx("bx");
writeFileSync(join(H, "accounts.json"), JSON.stringify({ accounts: [{ id: "a", label: "a" }, { id: "b", label: "b", configDir: prof },
	{ id: "ax", label: "ax", provider: "codex", dir: ax }, { id: "bx", label: "bx", provider: "codex", dir: bx }] }));
writeFileSync(join(H, "accounts-usage.json"), JSON.stringify({ a: { left: 60 }, b: { left: 60 }, ax: { left: 60 }, bx: { left: 60 }, _active: { id: "a" }, _active_codex: { id: "ax" } }));
writeFileSync(join(H, "session-accounts.json"), JSON.stringify({ s1: { pin: "b", active: "b" }, "codex:s1": { pin: "bx", active: "bx" } }));
const k = await import("../../plugins/account/accounts.ts");
const { accountsHub, accountsRelayAllowed } = await import("../../plugins/phi-anthropic/accounts-hub.ts");
const { createPhiCodexStream } = await import("../../plugins/phi-codex/index.ts");

test("plugins/account has no way to choose an account, for a session or at all", () => {
	assert.equal(k.plan, undefined);
	assert.equal(k.setSessionAccount, undefined, "no API to choose a session's account");
});

// brook 11-16: a session sticks to the account it last used (route-rotate.test.mjs); a legacy per-session pin is dropped.
test("codex stream: the session keeps the account it used, the legacy pin is dropped, and the one used is recorded", async () => {
	const used = [];
	const s = createPhiCodexStream({ token: async h => h, inner: (_m, _c, o) => { used.push(o.apiKey); return (async function* () { yield { type: "done", reason: "stop", message: { role: "assistant", content: [] } }; })(); } });
	for await (const _ of s({ id: "m", provider: "phi-codex" }, { messages: [] }, { sessionId: "s1" }));
	assert.deepEqual(used, [bx]);
	assert.equal(k.lastAccountUsed("s1", "codex"), "bx");
	assert.equal(phiState(H, "session-accounts.json")["codex:s1"].pin, undefined);
});

test("footer label shows the account actually used; no endpoint sets a session's account", async () => {
	k.recordAccountUsed("s2", "b");
	const hub = accountsHub()({ refreshSession() {} });
	assert.deepEqual(hub.summary("s2"), { account: "b" });
	assert.deepEqual(hub.session("s2"), { account: "b" });
	assert.equal(hub.route("POST", "/api/sessions/s2/account", async () => ({ account: "a" })), undefined);
	assert.equal(accountsRelayAllowed("/api/sessions/s2/account", "POST"), false);
});
