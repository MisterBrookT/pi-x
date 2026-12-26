// @area models @speed nightly @real (12-02: needs real pi, keychain, ffmpeg or live runtime; fails without them on the DGX runner)
// @passes-on-base config PR 2a: fixture moved from the old accounts.json/knobs form to config.json (strict schema), behavior unchanged
import "../helpers/real-temp.mjs";
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { noClaudeLogin } from "./fake-claude-login.mjs";
import "../account/phi-host.mjs";
import test from "node:test";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import registerPhiAnthropic from "../../plugins/phi-anthropic/index.ts";
import { claudeModelsOf } from "./claude-models.mjs";
import { claudeKeychainService, readClaudeToken } from "../../plugins/phi-anthropic/claude-auth.ts";

// Own account inventory: never route through the real ~/.phi accounts (their default lists ~/.claude-mbench first).
// One login that follows CLAUDE_CONFIG_DIR, as these tests set it.
process.env.PHI_HOME = await mkdtemp(join(tmpdir(), "phi-anthropic-home-"));
process.env.PI_CODING_AGENT_DIR = join(process.env.PHI_HOME, "agent"); // @real skips the preload; the real ~/.pi/agent is not for a test
await writeFile(join(process.env.PHI_HOME, "config.json"), JSON.stringify({ accounts: [{ id: "own", label: "own" }] }));
noClaudeLogin(process.env.PHI_HOME); // a test without its own stub finds no login, never the Mac's
const provider = "phi-anthropic";
const legacy = { type: "oauth", access: "old", refresh: "old-refresh", expires: 0 };

async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), "phi-claude-auth-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const authPath = join(dir, "auth.json");
  const configDir = join(dir, "claude");
  await mkdir(configDir);
  await writeFile(authPath, "{}", { mode: 0o600 });
  const runtime = await ModelRuntime.create({ authPath, modelsPath: null, modelsStorePath: join(dir, "models-cache.json"), refreshOnCreate: false });
  await registerPhiAnthropic({ registerProvider: runtime.registerNativeProvider.bind(runtime) });
  return { runtime, authPath, configDir };
}

const onPath = name => { for (const d of process.env.PATH.split(delimiter)) { try { return pathToFileURL(realpathSync(join(d, name))).href; } catch { /* the next folder */ } } throw new Error(`no ${name} on PATH`); };

async function credential(dir, token = "sk-ant-oat01-test", expiresAt = Date.now() + 3600000) {
  await writeFile(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt } }));
}

test("real Pi runtime uses public native auth without stored OAuth and reads fresh Claude credentials each request", async (t) => {
  const h = await harness(t);
  const before = await readFile(h.authPath, "utf8");
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = h.configDir;
  t.after(() => { if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old; });
  const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("unexpected refresh"); });
  if (process.platform === "darwin") {
    const bin = join(h.configDir, "security");
    await writeFile(bin, `#!/bin/sh
[ "$1" = find-generic-password ] && [ "$2" = -s ] && [ "$3" = "${claudeKeychainService(h.configDir)}" ] && [ "$4" = -w ] || exit 1
cat "${join(h.configDir, ".credentials.json")}"
`);
    await chmod(bin, 0o700);
    const path = process.env.PATH;
    process.env.PATH = `${h.configDir}:${path}`;
    t.after(() => { process.env.PATH = path; });
  }
  {
    await credential(h.configDir);
    assert.equal((await h.runtime.getAuth(provider)).auth.apiKey, "sk-ant-oat01-test");
    await credential(h.configDir, "sk-ant-oat01-new");
    assert.equal((await h.runtime.getAuth(h.runtime.getModel(provider, "claude-haiku-4-5"))).auth.apiKey, "sk-ant-oat01-new");
  }
  assert.equal((await h.runtime.getAuth(provider)).auth.apiKey, "sk-ant-oat01-new");
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await readFile(h.authPath, "utf8"), before);
  await registerPhiAnthropic({ registerProvider: h.runtime.registerNativeProvider.bind(h.runtime) });
  assert.equal((await h.runtime.getAuth(provider)).auth.apiKey, "sk-ant-oat01-new");
});

test("obsolete stored OAuth must be removed once before native auth takes precedence", async (t) => {
  const h = await harness(t);
  await writeFile(h.authPath, JSON.stringify({ [provider]: legacy }));
  const old = process.env.PHI_ANTHROPIC_API_KEY;
  process.env.PHI_ANTHROPIC_API_KEY = "configured-test-key";
  t.after(() => { if (old === undefined) delete process.env.PHI_ANTHROPIC_API_KEY; else process.env.PHI_ANTHROPIC_API_KEY = old; });
  const runtime = await ModelRuntime.create({ authPath: h.authPath, modelsPath: null, refreshOnCreate: false });
  await registerPhiAnthropic({ registerProvider: runtime.registerNativeProvider.bind(runtime) });
  assert.notEqual((await runtime.getAuth(provider))?.auth?.apiKey, "configured-test-key");
  assert.deepEqual(JSON.parse(await readFile(h.authPath, "utf8")), { [provider]: legacy });
});

test("models are available through real Pi enumeration without stored phi OAuth", async (t) => {
  const h = await harness(t);
  await writeFile(h.authPath, "{}");
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = h.configDir;
  t.after(() => { if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old; });
  if (process.platform === "darwin") {
    const bin = join(h.configDir, "security");
    await writeFile(bin, `#!/bin/sh\ncat "${join(h.configDir, ".credentials.json")}"\n`);
    await chmod(bin, 0o700);
    const path = process.env.PATH;
    process.env.PATH = `${h.configDir}:${path}`;
    t.after(() => { process.env.PATH = path; });
  }
  await credential(h.configDir);
  const available = await h.runtime.getAvailable(provider);
  assert.deepEqual(available.map(m => m.id).sort(), await claudeModelsOf(import.meta.url));
  assert.ok(available.some(model => model.id === "claude-haiku-4-5"));
  const request = await h.runtime.prepareRequest(available.find(model => model.id === "claude-haiku-4-5"));
  assert.equal(request.options.apiKey, "sk-ant-oat01-test");
  assert.equal(await readFile(h.authPath, "utf8"), "{}");
});

test("security subprocess times out rather than hanging on a stalled Keychain", { skip: process.platform !== "darwin" }, async (t) => {
  const h = await harness(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = h.configDir;
  t.after(() => { if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old; });
  const bin = join(h.configDir, "security");
  await writeFile(bin, "#!/bin/sh\nexec sleep 30\n");
  await chmod(bin, 0o700);
  const path = process.env.PATH;
  process.env.PATH = `${h.configDir}:${path}`;
  t.after(() => { process.env.PATH = path; });
  const start = Date.now();
  await assert.rejects(readClaudeToken(), /credentials unavailable/);
  assert.ok(Date.now() - start < 15000, "every security call ends by its own timeout (3 s in accounts.ts, then 5 s and one 3 s retry)");
});

test("missing, malformed and expired Claude credentials yield safe actionable errors", async (t) => {
  const h = await harness(t);
  const old = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = h.configDir;
  t.after(() => { if (old === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = old; });
  if (process.platform === "darwin") {
    const bin = join(h.configDir, "security");
    await writeFile(bin, `#!/bin/sh
cat "${join(h.configDir, ".credentials.json")}"
`);
    await chmod(bin, 0o700);
    const path = process.env.PATH;
    process.env.PATH = `${h.configDir}:${path}`;
    t.after(() => { process.env.PATH = path; });
  }
  await assert.rejects(readClaudeToken(), /Sign in with Claude Code/);
  await writeFile(join(h.configDir, ".credentials.json"), "secret-invalid-json");
  await assert.rejects(readClaudeToken(), e => /malformed/.test(e.message) && !e.message.includes("secret-invalid-json"));
  // brook 11-27: renewal is a direct POST to the token endpoint, never a `claude` run.
  await writeFile(join(h.configDir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-secret", refreshToken: "sk-ant-ort01-secret", expiresAt: 0 } }));
  const { createServer } = await import("node:http");
  let answer = [500, { error: "server_error" }];
  const server = createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(answer[0], { "content-type": "application/json" }); res.end(JSON.stringify(answer[1])); }); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = process.env.PHI_CLAUDE_TOKEN_URL;
  process.env.PHI_CLAUDE_TOKEN_URL = `http://127.0.0.1:${server.address().port}/t`;
  t.after(() => { server.close(); if (url === undefined) delete process.env.PHI_CLAUDE_TOKEN_URL; else process.env.PHI_CLAUDE_TOKEN_URL = url; });
  await assert.rejects(h.runtime.getAuth(provider), e => /refresh failed/.test(e.message) && !e.message.includes("secret"));
  answer = [200, { access_token: "sk-ant-oat01-secret", expires_in: -1 }];
  if (process.platform === "darwin") await writeFile(join(h.configDir, "security"), `#!/bin/sh\n[ "$1" = -i ] && exit 0\ncat "${join(h.configDir, ".credentials.json")}"\n`);
  await assert.rejects(readClaudeToken(), e => /remains expired/.test(e.message) && !e.message.includes("secret"));
});

test("Claude config directory gives a distinct stable Keychain service", () => {
  assert.equal(claudeKeychainService(), process.env.CLAUDE_CONFIG_DIR ? claudeKeychainService(process.env.CLAUDE_CONFIG_DIR) : "Claude Code-credentials");
  assert.notEqual(claudeKeychainService("/tmp/one"), claudeKeychainService("/tmp/two"));
});

test("other providers retain Pi auth resolution and cancelled calls do not read Claude credentials", async (t) => {
  const h = await harness(t);
  const abort = new AbortController();
  abort.abort(new Error("cancelled"));
  await assert.rejects(h.runtime.getAuth(provider, { signal: abort.signal }), /cancelled/);
  assert.equal(await h.runtime.getAuth("unregistered-provider"), undefined);
});

test("globally bundled Pi lists Phi models with isolated Claude credentials", async (t) => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const { resolve } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "phi-global-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const configDir = join(dir, "claude");
  await mkdir(configDir);
  await credential(configDir);
  const env = { ...process.env, PI_CODING_AGENT_DIR: join(dir, "agent"), CLAUDE_CONFIG_DIR: configDir };
  if (process.platform === "darwin") {
    const bin = join(dir, "security");
    await writeFile(bin, `#!/bin/sh\n[ "$1" = find-generic-password ] && [ "$2" = -s ] && [ "$3" = "${claudeKeychainService(configDir)}" ] && [ "$4" = -w ] || exit 1\ncat "${join(configDir, ".credentials.json")}"\n`);
    await chmod(bin, 0o700);
    env.PATH = `${dir}:${env.PATH}`;
  }
  const { stdout, stderr } = await promisify(execFile)("pi", ["--no-extensions", "--extension", resolve("plugins/phi-anthropic/index.ts"), "--list-models", "phi-anthropic"], { env, timeout: 30000 });
  const listed = stdout.split("\n").map(l => l.trim().split(/\s+/)).filter(([p]) => p === "phi-anthropic").map(([, id]) => id).sort();
  assert.deepEqual(listed, await claudeModelsOf(onPath("pi")));
  assert.doesNotMatch(stderr, /warn|error|refresh/i);
});
