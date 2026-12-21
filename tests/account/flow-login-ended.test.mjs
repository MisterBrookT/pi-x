// @area models @speed pr
// brook 2026-11-27: "Ended/empty logins are signed out: ready()/routable() ... treat a Claude profile whose stored
// credential has loginEnded, or empty access+refresh tokens, or refreshTokenExpiresAt in the past, as not ready;
// routing skips it; check() never counts it." (11-26: acme-me's login ended but still counted as ready.)
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as k from "../../plugins/account/accounts.ts";
import { decide } from "../../plugins/account/route-decide.ts";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "login-ended-")), old = { ...process.env };
	process.env.PHI_HOME = join(root, "phi"); mkdirSync(process.env.PHI_HOME);
	// Keychain stand-in: every keychain item is <root>/kc/<service>; a missing one is "not found" (44).
	const bin = join(root, "bin"), kc = join(root, "kc"); mkdirSync(bin); mkdirSync(kc);
	writeFileSync(join(bin, "security"), `#!/bin/sh\nf="${kc}/$3"\n[ -f "$f" ] || exit 44\ncat "$f"\n`); chmodSync(join(bin, "security"), 0o700);
	process.env.PATH = `${bin}:${process.env.PATH}`;
	t.after(() => { process.env = old; rmSync(root, { recursive: true, force: true }); });
	const profile = (id, oauth) => {
		const dir = join(root, id); mkdirSync(dir);
		writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "x" } }));
		const raw = oauth === "" ? "" : JSON.stringify({ claudeAiOauth: oauth });
		if (process.platform === "darwin") writeFileSync(join(kc, k.claudeKeychainService(dir)), raw);
		else writeFileSync(join(dir, ".credentials.json"), raw);
		return { id, label: id, configDir: dir };
	};
	return { profile };
}
const live = { accessToken: "sk-ant-oat01-a", refreshToken: "sk-ant-ort01-a", expiresAt: 0, refreshTokenExpiresAt: Date.now() + 86400_000 };

test("ended, emptied or past-end logins are signed out; a live one (even with an expired access token) is ready", t => {
	const f = fixture(t);
	assert.equal(k.ready(f.profile("ended", { loginEnded: "time_limit", accessToken: "", refreshToken: "", expiresAt: 0 })), false);
	assert.equal(k.ready(f.profile("empty", { accessToken: "", refreshToken: "", expiresAt: 0 })), false);
	assert.equal(k.ready(f.profile("pastend", { ...live, refreshTokenExpiresAt: Date.now() - 1000 })), false);
	assert.equal(k.ready(f.profile("live", live)), true);
	assert.equal(k.loginState(f.profile("live2", live)).loginEndsAt, live.refreshTokenExpiresAt);
});

test("routing skips a signed-out profile and uses the healthy second one", t => {
	const f = fixture(t);
	const list = [f.profile("dead", { loginEnded: "time_limit", accessToken: "", refreshToken: "", expiresAt: 0 }), f.profile("good", live)];
	assert.deepEqual(list.filter(a => k.routable(a)).map(a => a.id), ["good"]);
	const d = decide([{ model: "m", family: "claude" }], list.map(a => ({ id: a.id, family: "claude", usable: k.routable(a) })), [], Date.now(), [], "s1");
	assert.equal(d?.account, "good");
});
