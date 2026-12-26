// @area foryou @speed commit
// phi 2026-12-26: daemon.log held 265 lines with a Gmail token, 7 of them with the refresh token and client secret: they were
// curl arguments, and a failed call's error names the whole command. Arguments are also in the process list.
import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const dir = mkdtempSync(join(tmpdir(), "gmail-secrets-")), bin = mkdtempSync(join(tmpdir(), "gmail-bin-")), calls = join(bin, "calls");
process.env.PHI_GMAIL_DIR = dir; process.env.PATH = `${bin}:${process.env.PATH}`;
const command = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
command("security", "exit 1"); // no app password: the OAuth token is used
const { adapters } = await createJiti(import.meta.url).import("../../plugins/foryou/proactive-sources.ts");
const src = { kind: "gmail", name: "Gmail", account: "a@example.com" };
const login = expiry_date => {
	writeFileSync(join(dir, "credentials.json"), JSON.stringify({ tokens: { access_token: "ACCESS-1", refresh_token: "1//REFRESH", expiry_date } }));
	writeFileSync(join(dir, "gcp-oauth.keys.json"), JSON.stringify({ installed: { client_id: "ID", client_secret: "CLIENT-SECRET" } }));
	writeFileSync(calls, "");
};
const SECRET = /ACCESS-|REFRESH|CLIENT-SECRET/;

for (const [name, expiry] of [["reading mail", Date.now() + 3_600_000], ["refreshing the login", 0]])
	test(`${name}: a failed curl names no secret`, async () => {
		login(expiry); command("curl", "echo 'curl: (28) timed out' >&2; exit 28");
		await assert.rejects(adapters.gmail.fetch(src), e => { assert.match(e.message, /timed out/); assert.doesNotMatch(`${e.message} ${e.cmd} ${e.stack}`, SECRET); return true; });
	});

test("curl still gets the login and the token, on stdin and not as arguments", async () => {
	login(0);
	command("curl", `case "$*" in *"-K -"*) in=$(cat);; esac; printf 'ARGS %s\\nSTDIN %s\\n' "$*" "$in" >> ${calls}
case "$*" in *oauth2*) echo '{"access_token":"ACCESS-2","expires_in":3600}';; *) echo '{"messages":[]}';; esac`);
	assert.deepEqual(await adapters.gmail.fetch(src), []);
	const seen = readFileSync(calls, "utf8"), args = seen.split("\n").filter(l => l.startsWith("ARGS")).join("\n");
	assert.doesNotMatch(args, SECRET);
	assert.match(seen, /data = "refresh_token=1%2F%2FREFRESH"/);
	assert.match(seen, /data = "client_secret=CLIENT-SECRET"/);
	assert.match(seen, /header = "Authorization: Bearer ACCESS-2"/);
});
