// A scratch home for scripts/accounts.mjs: accounts, a keychain stand-in, agy and tmux stubs that record their calls.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeKeychainService } from "../../plugins/account/accounts.ts";

const script = fileURLToPath(new URL("../../scripts/accounts.mjs", import.meta.url));
const SECRET = "FAKESECRET", jwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ email: "cx@example.com" })).toString("base64url")}.${SECRET}`;
export const login = (o = {}) => JSON.stringify({ claudeAiOauth: { accessToken: `sk-ant-oat01-${SECRET}`, refreshToken: `sk-ant-ort01-${SECRET}`, expiresAt: Date.now() + 3600_000, refreshTokenExpiresAt: Date.now() + 86400_000, ...o } });
export function scratch(t) {
	const root = mkdtempSync(join(tmpdir(), "phi-acc-cmd-")), home = join(root, "phi"), bin = join(root, "bin"), kc = join(root, "kc"), calls = join(root, "calls");
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const d of [home, bin, kc]) mkdirSync(d);
	// Keychain stand-in: an item is <kc>/<service>; "slow" hangs, "broken" fails with the credential in its error text.
	const stub = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}\n`); chmodSync(join(bin, name), 0o700); };
	stub("security", `f="${kc}/$3"; [ -f "$f" ] || exit 44\ncase "$(cat "$f")" in slow) exec sleep 20;; broken) echo "${SECRET}" >&2; exit 51;; esac\ncat "$f"`);
	stub("agy", "exit 0"); stub("tmux", "exit 1");
	const claude = (id, item) => {
		const dir = join(root, id); mkdirSync(dir); writeFileSync(join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.com` } }));
		if (item !== undefined) writeFileSync(join(kc, claudeKeychainService(dir)), item);
		return { id, label: id, configDir: dir };
	};
	const codex = join(root, "cx"); mkdirSync(codex); writeFileSync(join(codex, "auth.json"), JSON.stringify({ tokens: { id_token: jwt, access_token: jwt, refresh_token: SECRET, account_id: "acct" } }));
	const save = accounts => writeFileSync(join(home, "config.json"), JSON.stringify({ accounts }));
	const run = (...args) => {
		const at = Date.now(), r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...process.env, HOME: root, PHI_HOME: home, PHI_AGY: join(bin, "agy"), PHI_HELM_SESSIONS: join(root, "helm"), PATH: `${bin}:${process.env.PATH}` } });
		assert.ok(!`${r.stdout}${r.stderr}`.includes(SECRET), "no credential in the output");
		return { code: r.status, body: JSON.parse(r.stdout), ms: Date.now() - at, stderr: r.stderr };
	};
	const started = () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
	return { root, home, claude, codex: { id: "cx", label: "cx", provider: "codex", dir: codex }, save, run, started };
}
export const states = r => Object.fromEntries(r.body.accounts.map(a => [a.id, a.state]));
