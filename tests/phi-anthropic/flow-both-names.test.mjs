// @area models @speed pr
// @passes-on-base it reads the names from provider-ids.ts, so it passes under either set; provider-ids.test.mjs pins the new names
// brook 2026-12-25 (provider rename): "phi-anthropic registers its provider under BOTH names (same models, auth and stream), so
// old sessions (phi-anthropic) and new ones (pi-anthropic) both resolve". The list shows each model once, both names send the
// same login, and one login is renewed once and stored once. Real Pi runtime; made-up sessions, logins and token server only.
import "../account/phi-host.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { fakeClaudeLogin } from "./fake-claude-login.mjs";
import { PROVIDERS } from "../../plugins/shared/provider-ids.ts";

const CLAUDE = PROVIDERS.anthropic.current, OTHER_CLAUDE = PROVIDERS.anthropic.other;
delete process.env.PI_SUBAGENT_CHILD; delete process.env.PHI_AGENT; delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.PHI_ANTHROPIC_API_KEY; delete process.env.PI_ANTHROPIC_API_KEY;
const home = process.env.PHI_HOME = mkdtempSync(join(tmpdir(), "phi-anthropic-names-")), agent = process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "phi-anthropic-names-agent-"));
const LOGIN = "sk-ant-oat01-fake-one", login = fakeClaudeLogin(home, { token: LOGIN });
writeFileSync(join(home, "config.json"), JSON.stringify({ accounts: [{ id: "x", label: "x", configDir: login }] }));
const { SessionManager } = await import("@earendil-works/pi-coding-agent");
const { piSession } = await import("../helpers/pi-session.mjs");
const { claudeKeychainService } = await import("../../plugins/account/accounts.ts");
const { default: anthropic, lostPickTarget } = await import("../../plugins/phi-anthropic/index.ts");
const { claudeAuth } = await import("../../plugins/phi-anthropic/claude-auth.ts");
const { accountOrder, record } = await import("../../plugins/account/route-log.ts");
const NAMES = [CLAUDE, OTHER_CLAUDE], ID = "claude-opus-5-5";
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = (provider, content = [{ type: "text", text: "yo" }]) => ({ role: "assistant", provider, model: ID, api: "anthropic-messages", stopReason: "stop", usage, content, timestamp: 2 });
const registered = async () => { const regs = new Map(); await anthropic({ events: {}, on() {}, registerProvider: c => { regs.set(c.id, c); } }); return regs; };
const SSE = [["message_start", { message: { usage: {} } }], ["message_delta", { delta: { stop_reason: "end_turn" }, usage: {} }], ["message_stop", {}]].map(([type, x]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...x })}\n\n`).join("");
/** One request through the registered provider `name`; what went out. */
async function send(regs, name, messages = [{ role: "user", content: "hi", timestamp: 1 }]) {
	const p = regs.get(name), model = p.getModels().find(m => m.id === ID), sent = [];
	const { auth } = await p.auth.apiKey.resolve({ signal: new AbortController().signal });
	let last;
	for await (const e of p.streamSimple(model, { messages }, { apiKey: auth.apiKey, fetch: async (_u, init) => { sent.push({ login: init.headers.Authorization, body: JSON.parse(init.body) }); return new Response(SSE, { status: 200 }); } })) last = e;
	assert.equal(last.type, "done", last.error?.errorMessage);
	return sent;
}

for (const provider of NAMES) {
	test(`a session saved on ${provider} resumes on it; the list shows each Claude model once`, { timeout: 30000 }, async t => {
		const dir = mkdtempSync(join(tmpdir(), "phi-anthropic-names-session-"));
		const saved = SessionManager.create(dir, dir);
		saved.appendModelChange(provider, ID);
		saved.appendMessage({ role: "user", content: "hi", timestamp: 1 });
		saved.appendMessage(reply(provider));
		const sessionManager = SessionManager.open(saved.getSessionFile(), dir);
		const h = await piSession(t, () => ({ content: [{ type: "text", text: "x" }] }), { resume: true, sessionManager, extensions: [anthropic] });
		assert.equal(`${h.session.model?.provider}/${h.session.model?.id}`, `${provider}/${ID}`);
		const listed = (await h.session.modelRuntime.getAvailable()).filter(m => NAMES.includes(m.provider));
		assert.ok(listed.length > 1); assert.ok(listed.every(m => m.provider === CLAUDE));
		assert.equal(new Set(listed.map(m => m.id)).size, listed.length);
	});
}

// Pi refuses a model id without a provider when two signed-in providers have it ("ambiguous across providers").
test("`pi --model claude-opus-5-5` still finds one provider; the other name follows at session start", async () => {
	const argv = process.argv;
	const load = async args => {
		process.argv = ["node", "pi", ...args];
		const ids = [], on = []; await anthropic({ events: {}, on: (n, f) => { if (n === "session_start") on.push(f); }, registerProvider: c => ids.push(c.id) });
		return { ids, start: () => on.forEach(f => f({}, {})) };
	};
	delete globalThis[Symbol.for("pix.providers.started")]; // the sessions opened above
	try {
		for (const args of [["--model", `${OTHER_CLAUDE}/${ID}`], ["--provider", OTHER_CLAUDE, "--model", ID], ["-c"]]) assert.deepEqual((await load(args)).ids, NAMES, args.join(" "));
		for (const args of [["--model", ID], ["--model", "opus-5-5:high"]]) {
			const pi = await load(args);
			assert.deepEqual(pi.ids, [CLAUDE], args.join(" "));
			pi.start(); assert.deepEqual(pi.ids, NAMES);
			// The same process opens another session (/resume, /reload): a saved pi-anthropic must resolve then.
			assert.deepEqual((await load(args)).ids, NAMES);
			delete globalThis[Symbol.for("pix.providers.started")];
		}
	} finally { process.argv = argv; delete globalThis[Symbol.for("pix.providers.started")]; }
});

test("both names have the same models, login and stream, and send the same login", async () => {
	const regs = await registered(), [a, b] = NAMES.map(n => regs.get(n));
	assert.deepEqual([...regs.keys()], NAMES);
	assert.equal(a.streamSimple, b.streamSimple); assert.equal(a.auth, b.auth);
	assert.deepEqual(a.getModels().map(({ provider, ...m }) => m), b.getModels().map(({ provider, ...m }) => m));
	assert.ok(b.getModels().every(m => m.provider === OTHER_CLAUDE));
	for (const n of NAMES) assert.deepEqual((await send(regs, n)).map(s => s.login), [`Bearer ${LOGIN}`], n);
});

test("signed thinking stays signed when a session changes between the two names; another provider's does not", async () => {
	const regs = await registered();
	const history = from => [{ role: "user", content: "q", timestamp: 1 }, reply(from, [{ type: "thinking", thinking: "made-up", thinkingSignature: "fake-sig" }, { type: "thinking", thinking: "", redacted: true, thinkingSignature: "fake-data" }, { type: "text", text: "hi" }]), { role: "user", content: "go on", timestamp: 3 }];
	const bodies = [];
	for (const to of NAMES) for (const from of NAMES) {
		const [{ body }] = await send(regs, to, history(from));
		const blocks = body.messages.find(m => m.role === "assistant").content;
		assert.deepEqual(blocks.slice(0, 2), [{ type: "thinking", thinking: "made-up", signature: "fake-sig" }, { type: "redacted_thinking", data: "fake-data" }], `${from} -> ${to}`);
		bodies.push(JSON.stringify([body.system, body.messages]).replace(/cch=\w+/, "")); // a checksum over the random user id
	}
	assert.equal(new Set(bodies).size, 1, "the same prompt under each name, so the prompt cache holds");
	const [{ body }] = await send(regs, OTHER_CLAUDE, history("anthropic"));
	assert.equal(body.messages.find(m => m.role === "assistant").content[0].type, "text");
});

test("a restart that lost a pick of either name moves back", () => {
	for (const provider of NAMES) assert.equal(lostPickTarget({ provider: "anthropic", id: ID }, [{ type: "model_change", provider, modelId: ID }]), ID, provider);
});

test("the API key: PI_ANTHROPIC_API_KEY first, then PHI_ANTHROPIC_API_KEY", async t => {
	t.after(() => { delete process.env.PI_ANTHROPIC_API_KEY; delete process.env.PHI_ANTHROPIC_API_KEY; });
	const key = async () => { const signal = new AbortController().signal; assert.equal((await claudeAuth.check({ signal })).source, "configured API key"); return (await claudeAuth.resolve({ signal })).auth.apiKey; };
	process.env.PHI_ANTHROPIC_API_KEY = "fake-old"; assert.equal(await key(), "fake-old");
	process.env.PI_ANTHROPIC_API_KEY = "fake-new"; assert.equal(await key(), "fake-new");
});

test("a limit met under one name holds under the other", () => {
	assert.deepEqual(accountOrder(`${OTHER_CLAUDE}/${ID}`, "claude"), ["x"]);
	record(home, `${CLAUDE}/${ID}`, "x", { kind: "limit", scope: "model" });
	for (const n of NAMES) assert.deepEqual(accountOrder(`${n}/${ID}`, "claude"), [], n);
});

// A `security` with a store of its own, so every item a renewal writes is seen (as in flow-direct-refresh.test.mjs).
const fakeSecurity = store => `#!${process.execPath}
const fs=require('fs'),path=require('path'),file=s=>path.join(${JSON.stringify(store)},encodeURIComponent(s)),a=process.argv.slice(2);
if(a[0]==='find-generic-password'){const s=a[a.indexOf('-s')+1];if(!fs.existsSync(file(s)))process.exit(44);
 process.stdout.write(a.includes('-w')?fs.readFileSync(file(s),'utf8')+'\\n':'    "acct"<blob>="fake-acct"\\n');process.exit(0);}
if(a[0]!=='-i')process.exit(1);let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const m=/-s "([^"]*)" -X ([0-9a-f]+)/.exec(i);fs.writeFileSync(file(m[1]),Buffer.from(m[2],'hex'));});`;

const access = age => ["sk-ant-oat", age].join("-"); // a made-up login; the plugin checks how it starts
test("both names in use at once, in one process and in two: one renewal, one stored login", { timeout: 60000 }, async t => {
	const root = mkdtempSync(join(tmpdir(), "phi-anthropic-names-renew-")), [phi, prof, bin, store, pi] = ["phi", "profile", "bin", "store", "agent"].map(d => { mkdirSync(join(root, d)); return join(root, d); });
	const mac = process.platform === "darwin", item = mac ? join(store, encodeURIComponent(claudeKeychainService(prof))) : join(prof, ".credentials.json");
	writeFileSync(join(phi, "config.json"), JSON.stringify({ accounts: [{ id: "good", label: "good", configDir: prof }] }));
	writeFileSync(join(prof, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "x" } }));
	writeFileSync(item, JSON.stringify({ claudeAiOauth: { accessToken: access("old"), refreshToken: "old", expiresAt: 1 } }));
	writeFileSync(join(bin, "security"), fakeSecurity(store)); chmodSync(join(bin, "security"), 0o700);
	const asked = [];
	const server = createServer((req, res) => { let b = ""; req.on("data", d => b += d); req.on("end", () => { asked.push(JSON.parse(b).refresh_token); setTimeout(() => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ access_token: access("new"), refresh_token: "new", expires_in: 28800 })); }, 300); }); });
	await new Promise(r => server.listen(0, "127.0.0.1", r)); t.after(() => server.close());
	const url = p => JSON.stringify(resolve(p)), code = names => `import ${url("tests/account/phi-host.mjs")};import anthropic from ${url("plugins/phi-anthropic/index.ts")};
const regs=new Map();await anthropic({events:{},on(){},registerProvider:c=>regs.set(c.id,c)});
const got=await Promise.all(${JSON.stringify(names)}.map(n=>regs.get(n).auth.apiKey.resolve({signal:new AbortController().signal})));console.log(got.map(g=>g.auth.apiKey).join());`;
	const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: root, PHI_HOME: phi, PI_CODING_AGENT_DIR: pi, PHI_CLAUDE_TOKEN_URL: `http://127.0.0.1:${server.address().port}/v1/oauth/token` };
	const run = names => promisify(execFile)(process.execPath, ["--input-type=module", "-e", code(names)], { env, timeout: 30000 }).then(r => r.stdout.trim());
	assert.deepEqual(await Promise.all([run(NAMES), run([CLAUDE]), run([OTHER_CLAUDE])]), [`${access("new")},${access("new")}`, access("new"), access("new")]);
	assert.deepEqual(asked, ["old"], "one renewal; a second would spend the single-use refresh token");
	assert.equal(JSON.parse(readFileSync(item, "utf8")).claudeAiOauth.refreshToken, "new");
	assert.deepEqual(readdirSync(store).map(decodeURIComponent), mac ? [claudeKeychainService(prof)] : [], "no second keychain item");
	assert.equal(existsSync(join(prof, ".credentials.json")), !mac);
	assert.ok(!existsSync(join(pi, "auth.json")) && !existsSync(join(agent, "auth.json")), "nothing in Pi's own login file");
});
