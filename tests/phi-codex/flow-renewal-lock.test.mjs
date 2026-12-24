// @area models @speed commit
// brook 2026-12-24 (via the lead): "Make our Codex login renewal safe across processes ... About 16 Pi processes plus the hub
// can refresh the same single-use refresh token at once ... Move that lock into one shared place used by both ... two real
// child processes, same scratch CODEX_HOME, a fake token server on 127.0.0.1 that rejects a reused refresh token; expect
// exactly one refresh and the same new token in both. Also: owner killed mid-refresh, failed refresh releases the lock."
// The Claude side of the same lock: tests/phi-anthropic/flow-auth-routing-lock.test.mjs and flow-direct-refresh.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const HOUR = 3600_000, AUTH = resolve("plugins/phi-codex/codex-auth.ts");
const jwt = c => `h.${Buffer.from(JSON.stringify(c)).toString("base64url")}.s`;
const token = (n, ms) => jwt({ n, exp: Math.floor((Date.now() + ms) / 1000) });

/** A scratch Codex home with an expired login, and a token server whose refresh tokens (r0, r1, ...) work once each. */
async function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "codex-lock-")), home = join(root, "codex"), file = join(home, "auth.json");
	mkdirSync(home); mkdirSync(join(root, "phi"));
	writeFileSync(file, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: token(0, -HOUR), refresh_token: "r0" } }));
	const f = { root, home, file, lock: join(home, "auth.json.renew.lock"), asked: [], valid: "r0", n: 0, answer: undefined, arrived: undefined, children: [] };
	const server = createServer((req, res) => {
		let body = ""; req.on("data", d => body += d); req.on("end", async () => {
			const refresh = new URLSearchParams(body).get("refresh_token"); f.asked.push(refresh); f.arrived?.();
			const send = (status, json) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(json)); };
			if (f.answer) return f.answer(send);
			if (refresh !== f.valid) return send(401, { error: "refresh_token_reused" });
			f.valid = `r${++f.n}`;
			const json = { access_token: token(f.n, HOUR), refresh_token: f.valid };
			setTimeout(() => send(200, json), 250);
		});
	});
	await new Promise(r => server.listen(0, "127.0.0.1", r));
	const url = `http://127.0.0.1:${server.address().port}/`;
	t.after(() => { for (const c of f.children) c.kill("SIGKILL"); server.closeAllConnections(); server.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });
	/** One process that asks for the token once told to; it can only reach the fake server. */
	f.child = async (options = "") => {
		const code = `import { codexToken } from ${JSON.stringify(AUTH)};
			const fetch = (_u, init) => globalThis.fetch(${JSON.stringify(url)}, init);
			process.stdin.once("data", async () => { process.stdin.destroy();
				try { const token = await codexToken(process.env.CODEX_HOME, { fetch, ${options} }); console.log(JSON.stringify({ token })); }
				catch (e) { console.log(JSON.stringify({ error: e.message })); } });
			console.log("ready");`;
		const child = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { PATH: process.env.PATH, HOME: root, PHI_HOME: join(root, "phi"), CODEX_HOME: home, CLAUDE_CONFIG_DIR: join(root, "claude") }, stdio: ["pipe", "pipe", "ignore"] });
		f.children.push(child);
		let out = "", ready, answered; const isReady = new Promise(r => { ready = r; }), answer = new Promise(r => { answered = r; });
		child.stdout.on("data", d => { out += d; const lines = out.split("\n"); if (lines.length > 1) ready(); if (lines.length > 2) answered(JSON.parse(lines[1])); });
		const done = new Promise(r => child.on("close", () => { ready(); r(JSON.parse(out.split("\n")[1] || "{}")); }));
		await isReady;
		return { kill: () => { child.kill("SIGKILL"); return done; }, go: (toEnd = true) => { child.stdin.write("go\n"); return toEnd ? done : answer.then(a => { child.kill("SIGKILL"); return done.then(() => a); }); } };
	};
	f.nextRequest = () => new Promise(r => { f.arrived = r; });
	f.saved = () => JSON.parse(readFileSync(file, "utf8")).tokens;
	f.clean = () => assert.deepEqual(readdirSync(home), ["auth.json"], "no lock or temp file left");
	return f;
}

test("two processes renewing one login refresh once and get the same new token", async t => {
	const f = await fixture(t), children = await Promise.all([f.child(), f.child()]);
	const [a, b] = await Promise.all(children.map(c => c.go()));
	assert.deepEqual(f.asked, ["r0"], "one refresh; a second one would reuse the single-use token");
	assert.equal(a.error, undefined); assert.equal(b.error, undefined);
	assert.equal(a.token, b.token);
	assert.equal(f.saved().access_token, a.token); assert.equal(f.saved().refresh_token, "r1");
	f.clean();
});

test("an owner killed mid-refresh: the next process sees it is dead and renews", async t => {
	const f = await fixture(t), owner = await f.child(), next = await f.child();
	f.answer = () => {}; // never answers and never uses the token up
	const sent = f.nextRequest(); void owner.go(); await sent; await owner.kill();
	assert.ok(existsSync(f.lock), "a killed process cannot clean up");
	f.answer = undefined; f.asked.length = 0;
	assert.equal((await next.go()).token, f.saved().access_token);
	assert.deepEqual(f.asked, ["r0"]);
	f.clean();
});

test("a live owner keeps its lock past the stale age (a slow renewal, a Mac that slept)", async t => {
	const f = await fixture(t), child = await f.child(), old = new Date(Date.now() - 120_000);
	writeFileSync(f.lock, `${process.pid} someone`); utimesSync(f.lock, old, old);
	const result = child.go();
	await new Promise(r => setTimeout(r, 400));
	assert.deepEqual(f.asked, []); assert.equal(readFileSync(f.lock, "utf8"), `${process.pid} someone`);
	rmSync(f.lock);
	assert.equal((await result).token, f.saved().access_token);
	f.clean();
});

test("several processes finding one stale lock still refresh once", async t => {
	const f = await fixture(t), children = await Promise.all([f.child(), f.child(), f.child(), f.child()]);
	writeFileSync(f.lock, "dead"); const old = new Date(Date.now() - 61_000); utimesSync(f.lock, old, old);
	const got = await Promise.all(children.map(c => c.go()));
	assert.deepEqual(f.asked, ["r0"]);
	assert.deepEqual(new Set(got.map(g => g.token)), new Set([f.saved().access_token]));
	f.clean();
});

test("a process killed while taking a lock over: the next one waits without blocking, then renews", async t => {
	const f = await fixture(t), guard = `${f.lock}.takeover`, old = new Date(Date.now() - 61_000);
	writeFileSync(f.lock, "dead"); utimesSync(f.lock, old, old); writeFileSync(guard, "");
	const child = await f.child("signal: AbortSignal.timeout(300)"), next = await f.child(), start = Date.now();
	const stopped = await child.go(false);
	assert.match(stopped.error, /abort|timeout/i); assert.ok(Date.now() - start < 2000, "the waiting process stays responsive");
	utimesSync(guard, old, old);
	assert.equal((await next.go()).token, f.saved().access_token);
	assert.deepEqual(f.asked, ["r0"]);
	f.clean();
});

test("a failed refresh releases the lock at once and writes nothing", async t => {
	const f = await fixture(t), before = readFileSync(f.file, "utf8"), [first, second] = await Promise.all([f.child(), f.child()]);
	f.answer = send => send(500, { error: "private-server-output" });
	const { error } = await first.go();
	assert.match(error, /token refresh failed \(500\)/); assert.doesNotMatch(error, /private-server-output/);
	assert.equal(readFileSync(f.file, "utf8"), before);
	f.clean();
	f.answer = undefined;
	assert.equal((await second.go()).token, f.saved().access_token);
});

test("a caller that aborts returns at once, but the sent refresh is still saved: its old token is used up", async t => {
	const f = await fixture(t), child = await f.child("signal: AbortSignal.timeout(100)");
	const { token: got, error } = await child.go();
	assert.equal(got, undefined); assert.match(error, /abort|timeout/i);
	assert.deepEqual(f.asked, ["r0"]);
	assert.equal(f.saved().refresh_token, "r1");
	f.clean();
});

test("a login written during the refresh (Codex CLI, a new sign-in) is kept, not overwritten", async t => {
	const f = await fixture(t), child = await f.child(), theirs = token(9, HOUR);
	f.answer = send => { writeFileSync(f.file, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: theirs, refresh_token: "r-cli" } })); send(200, { access_token: token(1, HOUR), refresh_token: "r1" }); };
	assert.equal((await child.go()).token, theirs);
	assert.equal(f.saved().refresh_token, "r-cli");
	f.clean();
});

test("a refresh refused because the Codex CLI renewed first uses the CLI's login", async t => {
	const f = await fixture(t), child = await f.child(), theirs = token(9, HOUR);
	f.answer = send => { writeFileSync(f.file, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: theirs, refresh_token: "r-cli" } })); send(401, { error: "refresh_token_reused" }); };
	assert.equal((await child.go()).token, theirs);
	assert.equal(f.saved().refresh_token, "r-cli");
	f.clean();
});
