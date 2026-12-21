// @area models @speed pr
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
import "./phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { phiState, seed } from "../helpers/phi-state.mjs";

const cli = new URL("../../plugins/account/accounts-cli.ts", import.meta.url).pathname;

function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "accountkit-cli-"));
  const home = join(root, "home"), phi = join(root, "phi"), bin = join(root, "bin"), trap = join(root, "trap");
  for (const d of [home, phi, bin]) mkdirSync(d, { recursive: true });
  // Any call to claude, or to security other than a read-only lookup, is a failure: the CLI must only print commands.
  // brook 11-27: reading a profile's keychain item (find-generic-password) tells a live login from an ended one.
  for (const name of ["security", "claude"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${name === "security" ? '[ "$1" = find-generic-password ] && exit 44\n' : ""}echo ${name} >> '${trap}'\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home, PHI_HOME: phi } });
  const json = f => phiState(phi, f); // brook 11-20: config.json + phi.db kv (tests/helpers/phi-state.mjs)
  const put = (f, v) => f === "config.json" ? writeFileSync(join(phi, f), JSON.stringify(v)) : seed(phi, f, v);
  return { home, phi, trap, run, json, put };
}

test("add creates the profile dir, appends the account, keeps other fields and prints a quoted login command", () => {
  const s = sandbox();
  s.put("config.json", { remote: { transports: ["tailscale"] }, accounts: [{ id: "own", label: "brook" }, { id: "cx", label: "Codex", provider: "codex", dir: "/x" }] });
  const r = s.run("add", "work2", "--label", "brook's work");
  assert.equal(r.status, 0, r.stderr);
  const dir = join(s.home, ".claude-work2");
  assert.ok(statSync(dir).isDirectory());
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  const file = s.json("accounts.json");
  assert.deepEqual(file.remote, { transports: ["tailscale"] }, "brook's other keys are kept");
  assert.deepEqual(file.accounts.slice(0, 2), [{ id: "own", label: "brook" }, { id: "cx", label: "Codex", provider: "codex", dir: "/x" }]);
  assert.deepEqual(file.accounts[2], { id: "work2", label: "brook's work", configDir: dir });
  assert.ok(r.stdout.includes(`CLAUDE_CONFIG_DIR='${dir}' claude`), r.stdout);
  assert.equal(statSync(join(s.phi, "config.json")).mode & 0o777, 0o600);
  assert.equal(existsSync(s.trap), false);
});

// brook 12-06: the built-in default is the one real login, own (~/.claude-mbench never existed).
test("add without an accounts file keeps the built-in default and rejects duplicates", () => {
  const s = sandbox();
  assert.equal(s.run("add", "x1").status, 0);
  assert.deepEqual(s.json("accounts.json").accounts.map(a => a.id), ["own", "x1"]);
  const dup = s.run("add", "x1");
  assert.notEqual(dup.status, 0);
  assert.match(dup.stderr, /exists/);
});

test("invalid ids and options are refused without writing", () => {
  const s = sandbox();
  for (const args of [["add", "../evil"], ["add", "a/b"], ["add", ""], ["add", "-x"], ["add", "ok", "--bogus"], ["add", "ok", "--label"], ["remove", ".."], ["frob"]]) {
    const r = s.run(...args);
    assert.notEqual(r.status, 0, args.join(" "));
  }
  assert.equal(existsSync(join(s.phi, "config.json")), false);
  assert.equal(existsSync(join(s.home, ".claude-..")), false);
});

test("remove prunes every reference, keeps the profile and only prints the keychain delete command", () => {
  const s = sandbox();
  assert.equal(s.run("add", "gone").status, 0);
  const dir = join(s.home, ".claude-gone");
  writeFileSync(join(dir, ".credentials.json"), "{}");
  s.put("accounts-usage.json", { gone: { left: 5 }, own: { left: 9 }, _active: { id: "gone" } });
  s.put("accounts-health.json", { gone: { reason: "ok" }, own: { reason: "ok" } });
  s.put("session-accounts.json", { s1: { pin: "gone" }, s2: { active: "gone", at: 1 }, s3: { pin: "own", active: "gone" }, s4: { active: "own" }, s5: { at: 1, extra: "keep" }, s6: { pin: "gone", at: 2, extra: "keep" } });
  const r = s.run("remove", "gone");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(s.json("accounts.json").accounts.map(a => a.id), ["own"]);
  assert.deepEqual(s.json("accounts-usage.json"), { own: { left: 9 } });
  assert.deepEqual(s.json("accounts-health.json"), { own: { reason: "ok" } });
  assert.deepEqual(s.json("session-accounts.json"), { s3: { pin: "own" }, s4: { active: "own" }, s5: { at: 1, extra: "keep" }, s6: { at: 2, extra: "keep" } });
  const hash = createHash("sha256").update(dir).digest("hex").slice(0, 8);
  assert.ok(r.stdout.includes(`security delete-generic-password -s 'Claude Code-credentials-${hash}'`), r.stdout);
  assert.ok(existsSync(join(dir, ".credentials.json")), "profile must stay");
  assert.equal(existsSync(s.trap), false);
  assert.notEqual(s.run("remove", "gone").status, 0);
});

test("disable, enable and list keep working and never print secrets", () => {
  const s = sandbox();
  s.run("add", "w");
  writeFileSync(join(s.home, ".claude-w", ".credentials.json"), JSON.stringify({ token: "sk-ant-SECRET" }));
  assert.equal(s.run("disable", "w").status, 0);
  assert.equal(s.json("accounts.json").accounts.find(a => a.id === "w").disabled, true);
  assert.equal(s.run("enable", "w").status, 0);
  assert.equal("disabled" in s.json("accounts.json").accounts.find(a => a.id === "w"), false);
  const l = s.run("list");
  assert.equal(l.status, 0, l.stderr);
  assert.ok(JSON.parse(l.stdout).accounts.some(a => a.id === "w" && a.ready));
  assert.ok(!l.stdout.includes("SECRET"));
  assert.notEqual(s.run("disable", "nope").status, 0);
});

test("remove prints the plain keychain command for the default profile, a resolved-path hash for relative dirs, none for Codex", () => {
  const s = sandbox();
  s.put("config.json", { accounts: [{ id: "own", label: "brook" }, { id: "rel", label: "R", configDir: "rel-dir" }, { id: "cx", label: "C", provider: "codex", dir: "/x" }] });
  const own = s.run("remove", "own");
  assert.equal(own.status, 0, own.stderr);
  assert.ok(own.stdout.includes("security delete-generic-password -s 'Claude Code-credentials'\n") || own.stdout.trimEnd().endsWith("-s 'Claude Code-credentials'"), own.stdout);
  const rel = s.run("remove", "rel");
  const hash = createHash("sha256").update(join(process.cwd(), "rel-dir")).digest("hex").slice(0, 8);
  assert.ok(rel.stdout.includes(`Claude Code-credentials-${hash}'`), rel.stdout);
  const cx = s.run("remove", "cx");
  assert.equal(cx.status, 0, cx.stderr);
  assert.ok(!cx.stdout.includes("security"), cx.stdout);
  assert.equal(existsSync(s.trap), false);
});

// brook 2026-11-20: the account records are phi.db kv (always valid JSON); the one hand-edited file is config.json.
test("malformed metadata stops every mutation before any write, naming only the file", () => {
  {
    const s = sandbox();
    writeFileSync(join(s.phi, "config.json"), '{"secret-ish": tok');
    for (const c of [["remove", "a"], ["add", "c"], ["disable", "a"]]) {
      const r = s.run(...c);
      assert.notEqual(r.status, 0, `${c}`);
      assert.ok(r.stderr.includes("config.json") && !r.stderr.includes("tok") && !r.stderr.includes("secret"), r.stderr);
    }
    assert.equal(readFileSync(join(s.phi, "config.json"), "utf8"), '{"secret-ish": tok');
  }
  const s = sandbox();
  s.put("config.json", { accounts: "nope" });
  assert.notEqual(s.run("add", "z").status, 0);
  assert.equal(existsSync(join(s.home, ".claude-z")), false);
});

test("add says whether the profile already has a login; a first-launch .claude.json alone is not one", () => {
  const s = sandbox();
  mkdirSync(join(s.home, ".claude-fresh"), { recursive: true });
  writeFileSync(join(s.home, ".claude-fresh", ".claude.json"), JSON.stringify({ firstStartTime: "x" }));
  const r = s.run("add", "fresh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Not logged in yet \(ready=false\)/);
  assert.equal(JSON.parse(s.run("list").stdout).accounts.find(a => a.id === "fresh").ready, false);
  mkdirSync(join(s.home, ".claude-old"), { recursive: true });
  writeFileSync(join(s.home, ".claude-old", ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "x@y" } }));
  assert.match(s.run("add", "old").stdout, /already has a login \(ready\)/);
});

test("usage refreshes every logged-in account and prints id, label, % left, resets and ready, never tokens", async () => {
  const s = sandbox();
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    const who = req.headers.authorization;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(who === "Bearer sk-ant-oat-AAA" ? { five_hour: { utilization: 20, resets_at: "2030-01-01T05:00:00Z" }, seven_day: { utilization: 40, resets_at: "2030-01-07T00:00:00Z" } } : { five_hour: { utilization: 100 }, seven_day: { utilization: 100 } }));
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    const login = (id, token) => { mkdirSync(join(s.home, `.claude-${id}`), { recursive: true }); writeFileSync(join(s.home, `.claude-${id}`, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt: Date.now() + 3600_000, refreshToken: "sk-ant-ort-REFRESH" } })); };
    s.put("config.json", { accounts: [{ id: "one", label: "One", configDir: join(s.home, ".claude-one") }, { id: "two", label: "Two", configDir: join(s.home, ".claude-two") }, { id: "new", label: "New", configDir: join(s.home, ".claude-new") }] });
    login("one", "sk-ant-oat-AAA"); login("two", "sk-ant-oat-BBB");
    s.put("accounts-usage.json", { two: { left: 0, coolUntil: Date.now() + 3600_000 } });
    const run = (...a) => new Promise(r => { const p = spawn(process.execPath, [cli, ...a], { env: { PATH: "/usr/bin:/bin", HOME: s.home, PHI_HOME: s.phi, PHI_ACCOUNTKIT_USAGE_URL: `http://127.0.0.1:${server.address().port}/u` } }); let o = ""; p.stdout.on("data", d => o += d); p.on("close", c => r({ status: c, stdout: o })); });
    const j = await run("usage", "--json");
    assert.equal(j.status, 0);
    const rows = JSON.parse(j.stdout);
    assert.deepEqual(rows.map(r => [r.id, r.left, r.ready]), [["one", 60, true], ["two", 0, true], ["new", undefined, false]]);
    assert.equal(rows[0].fiveHourReset, "2030-01-01T05:00:00Z");
    assert.equal(rows[0].sevenDayReset, "2030-01-07T00:00:00Z");
    const plain = await run("usage");
    assert.match(plain.stdout, /^id\s+label\s+left\s+5h reset\s+7d reset\s+ready/m);
    assert.match(plain.stdout, /one\s+One\s+60%/);
    for (const out of [j.stdout, plain.stdout]) assert.ok(!/sk-ant|@/.test(out), "no tokens or emails");
  } finally { server.close(); }
});
