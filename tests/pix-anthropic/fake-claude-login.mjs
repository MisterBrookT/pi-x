// A Claude Code login that lives only in a test's PIX_HOME: a profile dir with .credentials.json, and (on macOS) a
// `security` stub first on PATH that answers for that profile's keychain item and refuses every other item.
// Tests must never read the Mac's real Claude credentials (brook 2026-11-30: the real item was malformed and failed them).
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeKeychainService } from "../../plugins/account/accounts.ts";

/** Returns the profile dir to use as an account's configDir. Call again with another token to rotate it. */
export function fakeClaudeLogin(home, { name = "claude-prof", token = "sk-ant-oat01-fake-fixture-not-a-secret" } = {}) {
	const prof = join(home, name), bin = join(home, "fake-bin");
	mkdirSync(prof, { recursive: true }); mkdirSync(bin, { recursive: true });
	writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: `test-${name}` } }));
	writeFileSync(join(prof, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: Date.now() + 3600000 } }));
	const security = join(bin, "security");
	writeFileSync(security, `#!/bin/sh\n[ "$3" = "${claudeKeychainService(prof)}" ] || exit 1\ncat "${join(prof, ".credentials.json")}"\n`);
	chmodSync(security, 0o700);
	if (!process.env.PATH.startsWith(`${bin}:`)) process.env.PATH = `${bin}:${process.env.PATH}`;
	return prof;
}

/** No login at all: any keychain read finds nothing (a `security` stub that refuses every item). */
export function noClaudeLogin(home) {
	const bin = join(home, "fake-bin"), security = join(bin, "security");
	mkdirSync(bin, { recursive: true });
	writeFileSync(security, "#!/bin/sh\nexit 1\n");
	chmodSync(security, 0o700);
	if (!process.env.PATH.startsWith(`${bin}:`)) process.env.PATH = `${bin}:${process.env.PATH}`;
}
