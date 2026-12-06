// @area tools @speed commit
import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const root = mkdtempSync(join(tmpdir(), "history-"));
process.env.PHI_HISTORY_DB = join(root, "history.db");
process.env.PHI_SESSIONS_DIR = join(root, "sessions");
const store = await jiti.import("../../plugins/history/store.ts");
const { default: registerHistory } = await jiti.import("../../plugins/history/index.ts");

let n = 0;
const line = (o) => JSON.stringify({ id: `e${++n}`, timestamp: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(), ...o }) + "\n";
const user = (text) => line({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const asst = (text, extra = []) => line({ type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "secret thinking zebracorn" }, ...extra, { type: "text", text }] } });
function session(name, body) {
  const dir = join(root, "sessions", "--x--"); mkdirSync(dir, { recursive: true });
  const f = join(dir, `${name}.jsonl`);
  writeFileSync(f, line({ type: "session", id: name }) + line({ type: "session_info", name }) + body);
  return f;
}
function tools() {
  const t = {}, on = {};
  registerHistory({ registerTool: x => { t[x.name] = x; }, on: (e, f) => { on[e] = f; } });
  return { t, on };
}
const ctx = (file) => ({ sessionManager: { getSessionFile: () => file } });
const text = r => r.content[0].text;

test("only user text, assistant text and compaction summaries are searchable; tool calls, results, thinking, custom and system are not", async () => {
  const f = session("only-talk", [
    user("Please remember the dev branch rule: merge to dev only."),
    asst("Understood, dev branch rule noted.", [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "echo toolcallmarker" } }]),
    line({ type: "message", message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: [{ type: "text", text: "toolresultmarker dev branch rule" }] } }),
    line({ type: "message", message: { role: "system", content: "systemmarker dev branch rule" } }),
    line({ type: "custom_message", customType: "phi-chat", content: "custommarker dev branch rule", display: true }),
    line({ type: "message", message: { role: "user", content: [{ type: "image", data: "iVBORimagemarker" }] } }),
    line({ type: "compaction", summary: "Summary: summarymarker; brook set the dev branch rule." }),
    user("[4u] 12 new items\nbatchbodymarker long mail dump"),
  ].join(""));
  const { t } = tools();
  const all = (q) => t.history_search.execute("1", { query: q }, undefined, undefined, ctx(f)).then(text);
  assert.match(await all("dev branch rule"), /merge to dev only/);
  assert.match(await all("summarymarker"), /summary/);
  for (const q of ["toolcallmarker", "toolresultmarker", "zebracorn", "systemmarker", "custommarker", "imagemarker", "batchbodymarker"]) assert.match(await all(q), /No match/, q);
  assert.match(await all("12 new items"), /\[batch\]/, "a 4u batch is a one-line stub");
});

test("snippets are ~300 chars, total output ≤ ~3k, history_read caps one message at 4k and pages", async () => {
  const big = "dev branch rule " + "word ".repeat(3000);
  const f = session("caps", Array.from({ length: 30 }, () => user(big)).join(""));
  const { t } = tools();
  const r = await t.history_search.execute("1", { query: "branch rule", limit: 20 }, undefined, undefined, ctx(f));
  const hits = text(r).split("\n\n");
  assert.equal(hits.length, 20);
  assert.ok(text(r).length <= 3000 + 20 * 120, `total ${text(r).length}`);
  for (const h of hits) assert.ok(h.split("\n")[1].length <= 302);
  const one = await t.history_search.execute("1", { query: "branch rule", limit: 1 }, undefined, undefined, ctx(f));
  assert.ok(one.content[0].text.split("\n")[1].length >= 250, "a single hit gets the full ~300");
  const id = r.details.hits[0].id;
  const read = text(await t.history_read.execute("2", { id }));
  assert.ok(read.length <= 4000 + 200, `read ${read.length}`);
  assert.match(read, /more chars: history_read offset=4000/);
  assert.ok(!/more chars/.test(text(await t.history_read.execute("3", { id, offset: 12000 }))));
});

test("incremental: only new complete lines are indexed; a half-written line waits; turn end picks up the rest", async () => {
  const f = session("incr", user("first message alpha-one"));
  assert.ok(store.indexFile(f) >= 1);
  assert.equal(store.indexFile(f), 0, "nothing new: nothing read");
  const next = user("second message beta-two");
  appendFileSync(f, next.slice(0, 30));
  assert.equal(store.indexFile(f), 0, "half a line is not indexed");
  appendFileSync(f, next.slice(30));
  const { t, on } = tools();
  on.agent_end({}, ctx(f));
  assert.equal(store.indexFile(f), 0, "agent_end already indexed it");
  assert.match(text(await t.history_search.execute("1", { query: "beta-two" }, undefined, undefined, ctx(f))), /second message/);
  assert.equal(store.search({ query: "alpha-one", files: [f] }).length, 1, "no duplicates");
});

test("credentials are redacted in snippets and reads", async () => {
  const f = session("secrets", [
    user("deploy note: token=abcd1234secretvalue and password: hunter2pass"),
    user("deploy note: key sk-ant-oat01-AAAABBBBCCCCDDDDEEEE and ghp_abcdefghijklmnopqrstuvwxyz0123 and Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig"),
    user("deploy note: https://brook:s3cretpw@example.com/x and -----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----"),
  ].join(""));
  const { t } = tools();
  const r = await t.history_search.execute("1", { query: "deploy note", limit: 5 }, undefined, undefined, ctx(f));
  const reads = await Promise.all(r.details.hits.map(h => t.history_read.execute("2", { id: h.id }).then(text)));
  for (const out of [text(r), ...reads]) for (const s of ["abcd1234secretvalue", "hunter2pass", "AAAABBBBCCCC", "ghp_abcdef", "eyJhbGci", "s3cretpw", "MIIEow"]) assert.ok(!out.includes(s), `${s} leaked`);
  assert.match(reads.join(""), /\[redacted/);
  assert.equal(store.search({ query: "hunter2pass" }).length, 0, "not even stored");
});

test("session filter, since/until, and default = current session", async () => {
  const a = session("alpha-sess", user("shared phrase gamma")), b = session("beta-sess", user("shared phrase gamma"));
  const { t } = tools();
  const q = (p, f = a) => t.history_search.execute("1", { query: "shared phrase gamma", ...p }, undefined, undefined, ctx(f));
  assert.equal((await q({})).details.hits.length, 1);
  assert.equal((await q({ session: "all" })).details.hits.length, 2);
  assert.deepEqual((await q({ session: "beta" })).details.hits.map(h => h.session), ["beta-sess"]);
  assert.equal((await q({ since: "2030-01-01" })).details.hits.length, 0);
  assert.equal((await q({ until: "2030-01-01" })).details.hits.length, 1);
  assert.match(text(await q({ session: "nope" })), /No session matches/);
});
