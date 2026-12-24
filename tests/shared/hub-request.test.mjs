// @area tools @speed pr
// 2026-12-25: a client that stalled past the hub's 5 s idle limit sent its next call on the closed connection (ECONNRESET).
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { hubClient, runAction } from "../../plugins/agents/run.ts";
import { hubRequest } from "../../plugins/shared/hub-request.ts";

test("every hub request has its own connection; answers, errors and timeouts come back", async t => {
	const seen = [], sockets = new Set();
	const hub = createServer((req, res) => {
		sockets.add(req.socket);
		let body = ""; req.on("data", d => { body += d; });
		req.on("end", () => { seen.push([req.method, req.url, req.headers.authorization, body]); if (req.url === "/slow") return; res.writeHead(req.url === "/bad" ? 503 : 200).end(req.url === "/text" ? "hi" : '{"a":"é"}'); });
	});
	await new Promise(ok => hub.listen(0, "127.0.0.1", ok));
	t.after(() => { hub.closeAllConnections(); hub.close(); });
	const o = { port: hub.address().port, token: "tok", timeoutMs: 5000 };
	assert.deepEqual(await hubRequest("/x", o), { status: 200, ok: true, body: { a: "é" } });
	assert.deepEqual(await hubRequest("/bad", { ...o, body: { b: "é" } }), { status: 503, ok: false, body: { a: "é" } });
	assert.equal((await hubRequest("/text", o)).body, undefined);
	assert.deepEqual(seen, [["GET", "/x", "Bearer tok", ""], ["POST", "/bad", "Bearer tok", '{"b":"é"}'], ["GET", "/text", "Bearer tok", ""]]);
	assert.equal(sockets.size, 3, "no connection is used twice");
	await assert.rejects(hubRequest("/slow", { ...o, timeoutMs: 100 }), /abort|timeout/i);
	hub.closeAllConnections(); await new Promise(ok => hub.close(ok));
	await assert.rejects(hubRequest("/x", o), /ECONNREFUSED/);
});

// The hub in its own process, as the real one: it closes idle connections while this process is stalled.
const HUB = `const calls = []; const s = require("node:http").createServer({ keepAliveTimeout: 300 }, (q, r) => { q.resume(); q.on("end", () => {
	if (q.url === "/calls") return r.end(JSON.stringify(calls)); calls.push(q.method + " " + q.url); r.end('{"id":"r1","at":"research"}'); }); });
s.listen(0, "127.0.0.1", () => console.log(s.address().port));`;
const stall = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test("after a stall past the hub's idle limit: plain fetch is reset, a hub read and a workflow start go through, once", async t => {
	const hub = spawn(process.execPath, ["-e", HUB], { stdio: ["ignore", "pipe", "inherit"] });
	t.after(() => hub.kill());
	const port = Number(String((await once(hub.stdout, "data"))[0])), url = `http://127.0.0.1:${port}/other`;
	const plain = () => fetch(url, { method: "POST", body: "{}" }).then(r => r.text());
	/** fetch now holds a connection the hub has closed, and this process has not heard of it. */
	const stalled = async () => { await plain(); stall(100); await plain(); stall(2500); };
	await stalled();
	await assert.rejects(plain(), e => e.cause?.code === "ECONNRESET", "the reproduction: without it this test proves nothing");
	await stalled();
	assert.equal((await hubRequest("/api/groups", { port, token: "tok", timeoutMs: 5000 })).status, 200);
	await stalled();
	const said = await runAction(hubClient({ port, token: "tok" }), { action: "start", workflow: "build", goal: "x" }, () => true);
	assert.match(said.text, /^Started r1/);
	const { body } = await hubRequest("/calls", { port, token: "tok", timeoutMs: 5000 });
	assert.equal(body.filter(c => c === "POST /api/agents/runs").length, 1, "a start is sent once");
});
