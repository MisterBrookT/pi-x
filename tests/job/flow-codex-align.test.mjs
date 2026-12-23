// @area job/subagents @speed commit
// brook 11-10: "#1 also 1-3, align with codex. #2 agreed": questions take 1-3; helpers don't ask mid-task,
// they finish and report (Codex child-agent model); no contact_supervisor bridge.
import test from "node:test"; import assert from "node:assert/strict";
import { readFileSync, mkdtempSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
test("question: 1-3 everywhere", () => {
  const s = readFileSync("plugins/question/index.ts", "utf8");
  assert.doesNotMatch(s, /2-4/); assert.match(s, /maxItems: 3/);
});
test("subagent bridge off: no contact_supervisor addendum", async () => {
  const { quietSubagentAttention } = await import("../../plugins/subagents/subagent-settings.ts");
  const p = join(mkdtempSync(join(tmpdir(), "sa-")), "config.json");
  quietSubagentAttention(p);
  const c = JSON.parse(readFileSync(p, "utf8"));
  assert.equal(c.intercomBridge?.mode, "off"); assert.deepEqual(c.control.notifyOn, []);
  // brook 11-10: 0.87 hid `subagent` behind a subagents_enable call, so the tool vanished from sessions. Always on.
  assert.equal(c.toolActivation, "eager");
});
test("roles say: finish and report, blockers go in the report", () => {
  for (const r of ["worker", "scout"]) {
    const s = readFileSync(`tests/subagents/fixtures/${r}.md`, "utf8");
    assert.match(s, /earlier conversation is only context/); assert.match(s, /say exactly what you need in your report/);
    assert.doesNotMatch(s, /brook/);
  }
});
