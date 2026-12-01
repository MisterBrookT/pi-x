// @area models @group commit
// brook 11-12: Fable 5.2 failed with 400 claude_code_version_too_old (we sent 2.1.280). Our fingerprint must not trail the installed CLI.
import test from "node:test"; import assert from "node:assert/strict"; import { execFileSync } from "node:child_process"; import { readFileSync } from "node:fs";
const ours = readFileSync(new URL("../../plugins/pix-anthropic/fingerprint.ts", import.meta.url), "utf8").match(/claudeCodeVersion = "([\d.]+)"/)[1];
const n = v => v.split(".").map(Number), ge = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };
test("pix-anthropic claudeCodeVersion >= installed claude CLI", t => {
  let cli; try { cli = execFileSync("claude", ["--version"], { encoding: "utf8" }).match(/\d+\.\d+\.\d+/)[0]; } catch { return t.skip("no claude CLI"); }
  assert.ok(ge(n(ours), n(cli)), `fingerprint ${ours} < installed ${cli}; bump plugins/pix-anthropic/fingerprint.ts`);
});
