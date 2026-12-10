// @area relay/pins @speed pr
import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { webcrypto, randomBytes } from "node:crypto";
import { mkdtemp, readFile, stat, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayRoom, sealRelayFrame, openRelayFrame, rotateRelayKey, relayOrigin } from "../../../../plugins/remote/transports/cloudflare/relay-agent.ts";
import { remoteRelayWebScript } from "../../../../plugins/remote/web/remote-relay-web.ts";
import { remoteAppHtml } from "../../../../plugins/remote/web/build.ts";
import { flat } from "../../../helpers/session-read.mjs";

const browser = vm.createContext({ crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, EventTarget, MessageEvent, setTimeout, clearTimeout, console, Response, Blob, DecompressionStream });
vm.runInContext(remoteRelayWebScript, browser);
const evaluate = (expression) => vm.runInContext(expression, browser);


test("on hello the Mac sends the list and plugin events, no transcript: the phone asks 'after cursor' itself", async t => {
  const { WebSocketServer } = await import("ws");
  const { startRemoteHub } = await import("../../../../plugins/remote/hub/remote-hub.ts");
  const { startRemoteRelayAgent } = await import("../../../../plugins/remote/transports/cloudflare/relay-agent.ts");
  const token = "r".repeat(32), secret = "s".repeat(43), auth = { authorization: `Bearer ${token}` };
  const { forYouHub } = await import("../../../../plugins/foryou/hub.ts");
  const fyDir = await (await import("node:fs/promises")).mkdtemp(join(tmpdir(), "phi-relay-fy-"));
  const hub = await startRemoteHub({ token, port: 0, plugins: [forYouHub({ dir: fyDir })] });
  t.after(() => hub.close());
  // 25 turns of 4 messages: a user prompt, then assistant/tool messages.
  const messages = Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, role: i % 4 ? "assistant" : "user", text: `msg ${i}` }));
  for (const id of ["a", "b", "c"]) await fetch(`http://127.0.0.1:${hub.port}/agent/${id}`, { method: "PUT", headers: auth, body: JSON.stringify({ name: id, cwd: "/tmp", busy: false, messages }) });
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  t.after(() => server.close());
  await new Promise(r => server.once("listening", r));
  const frames = [];
  server.on("connection", socket => {
    socket.on("message", data => { const text = String(data); if (text === "ping") return socket.send("pong"); try { frames.push(openRelayFrame(secret, text)); } catch {} });
    setTimeout(() => socket.send(sealRelayFrame(secret, { kind: "hello", active: "b" })), 100);
  });
  const agent = startRemoteRelayAgent({ origin: `http://127.0.0.1:${server.address().port}/`, secret, localBase: `http://127.0.0.1:${hub.port}`, localToken: token });
  t.after(() => agent.stop());
  await agent.ready;
  for (let i = 0; i < 80 && !frames.some(f => f.event === "foryou"); i++) await new Promise(r => setTimeout(r, 25));
  await new Promise(r => setTimeout(r, 150));
  const order = frames.filter(f => f.kind === "event").map(f => f.event);
  assert.ok(order.includes("sessions") && order.includes("foryou"));
  assert.ok(!order.includes("session"), "no transcript is pushed on hello");
  // The full transcript is still available on demand ("Show earlier").
  const full = await (await fetch(`http://127.0.0.1:${hub.port}/api/sessions/b?after=0&all=1`, { headers: auth })).json().then(flat);
  assert.equal(full.messages.length, 100);
});