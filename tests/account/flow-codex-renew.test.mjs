// @area models @speed commit
// brook 2026-12-19: "phi is the only sign-in place and the only renewer of the Codex logins (~/.codex, ~/.codex-crew); a
// gateway reads a stripped copy, so it must never go stale. A hub job once a day (and 1 min after the hub starts) refreshes
// every enabled codex account whose access token expires within 2 days. A refused refresh shows on the row as
// 'renewal failed: <status>' with Sign in. Requests keep the 5-min margin."
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const T = mkdtempSync(join(tmpdir(), "renew-")); process.env.PHI_HOME = T; process.env.PHI_AGY = ""; process.env.PHI_HELM_SESSIONS = join(T, "helm");
const { codexToken } = await import("../../plugins/phi-codex/codex-auth.ts");
const { renewCodexLogins } = await import("../../plugins/account/codex-renew.ts");
await import("../../plugins/account/hub.ts"); // binds phi's store
const { accountRows } = await import("../../plugins/account/account-rows.ts");

const DAY = 86400_000;
const jwt = c => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
const home = (id, expMs) => { const d = join(T, id); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: jwt({ exp: Math.floor(expMs / 1000) }), refresh_token: `r-${id}` } })); return d; };
const access = d => JSON.parse(readFileSync(join(d, "auth.json"), "utf8")).tokens.access_token;
const now = Date.now();
const soon = home("soon", now + DAY), later = home("later", now + 5 * DAY), refused = home("refused", now + DAY), none = join(T, "none");
writeFileSync(join(T, "config.json"), JSON.stringify({ accounts: [
	{ id: "soon", label: "s", provider: "codex", dir: soon }, { id: "later", label: "l", provider: "codex", dir: later },
	{ id: "refused", label: "r", provider: "codex", dir: refused }, { id: "none", label: "n", provider: "codex", dir: none },
	{ id: "off", label: "o", provider: "codex", dir: soon, disabled: true },
] }));

test("the job renews a login expiring within 2 days, leaves one with 5 days, and shows a refused renewal on the row", async () => {
	const asked = [], lines = [];
	const fetch = async (_u, init) => { const r = new URLSearchParams(init.body).get("refresh_token"); asked.push(r);
		return r === "r-refused" ? new Response("no", { status: 401 }) : Response.json({ access_token: jwt({ exp: Math.floor((now + 10 * DAY) / 1000) }) }); };
	const out = await renewCodexLogins(l => lines.push(l), { fetch });
	assert.deepEqual(asked.sort(), ["r-refused", "r-soon"], "only the logins near their end, once each; none without auth.json, none switched off");
	assert.deepEqual(out.map(r => [r.id, r.status]), [["soon", "renewed"], ["later", "fresh"], ["refused", "failed"]]);
	assert.ok(access(soon).length > 0 && JSON.parse(Buffer.from(access(soon).split(".")[1], "base64url")).exp * 1000 > now + 9 * DAY);
	assert.equal(lines.length, 2, lines.join("\n"));
	assert.ok(!lines.join("\n").match(/eyJ|r-soon|h\./), "no token in the log");
	const row = accountRows().find(r => r.id === "refused");
	assert.match(row.problem, /renewal failed: 401/); assert.ok(row.signIn);
	assert.equal(accountRows().find(r => r.id === "soon").problem, undefined);
});

test("requests keep the 5-minute margin: a token with 1 day left is used as is", async () => {
	const d = home("req", now + DAY), before = access(d);
	assert.equal(await codexToken(d, { fetch: () => assert.fail("no refresh") }), before);
});
