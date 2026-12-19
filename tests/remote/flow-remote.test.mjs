// @area ui-phone @speed pr
// brook 2026-12-11: "every extra extension like subagents should move to phi-brook": these cases moved from phi's tests/remote/flow-remote.test.mjs with the plugins they test.
// @passes-on-base repo split 3b (2026-12-10): personal-plugin cases moved to phi-personal; the base cases are unchanged
import assert from "node:assert/strict";
import { sessionHub } from "../helpers/session-hub.mjs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Script } from "node:vm";
import registerRemote, { shouldShowRemotePairing } from "../../plugins/remote/index.ts";
import { cloudflare } from "../../plugins/remote/transports/cloudflare/index.ts";
import { startRemoteHub } from "../../plugins/remote/hub/remote-hub.ts"; import { readRemoteToken } from "../../plugins/core/hub-paths.ts"; import { fitRemoteSnapshot } from "../../plugins/remote/session/fit-snapshot.ts";
import { privateServeUrl, serveUrl } from "../../plugins/remote/transports/tailscale/cli.ts";
import { openPairingQR } from "../../plugins/remote/transports/pair.ts";
import { branchMessages, remoteMessages, remoteMedia } from "../../plugins/remote/session/remote-state.ts";
import { screenRows, statusPart } from "../../plugins/core/screen-state.ts";
import { subagentLine, subagentStale } from "../../plugins/core/subagent-line.ts";
import { remoteAppHtml } from "../../plugins/remote/web/build.ts";
import { call, piSession, say } from "../helpers/pi-session.mjs";
import registerBackground from "../../plugins/job/index.ts";
import { flat } from "../helpers/session-read.mjs";

const token = "t".repeat(32);
const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

test("the phone sees the current todo plan from a real Pi session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "phi-remote-todo-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  const tokenPath = join(dir, "token");
  const probe = await sessionHub(t, tokenPath), port = probe.port;
  const { default: registerTodo } = await import("../../plugins/todo/index.ts");
  const replies = [
    // brook 11-10: update_plan replaced the todo tool (one call sends the whole plan); the todo alias is gone.
    () => call("update_plan", { plan: [{ step: "Read", status: "pending" }, { step: "Fix", status: "pending" }] }),
    () => say("planned"),
    () => call("update_plan", { plan: [{ step: "Read", status: "completed" }, { step: "Fix", status: "pending" }] }, "t2"),
    () => say("one done"),
  ];
  const h = await piSession(t, () => replies.shift()(), { tools: ["update_plan"], extensions: [registerTodo, pi => registerRemote(pi, { port, tokenPath, transports: [] })] });
  await h.session.prompt("/rc");
  const headers = { authorization: `Bearer ${(await readFile(tokenPath, "utf8")).trim()}` };
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/sessions/${h.session.sessionManager.getSessionId()}?after=0&all=1`, { headers })).json().then(flat);
  await h.session.prompt("plan");
  await h.session.prompt("continue");
  let todos;
  for (let i = 0; i < 60; i++) { todos = (await get()).todos; if (todos?.[0]?.status === "done") break; await new Promise(r => setTimeout(r, 50)); }
  assert.deepEqual(todos?.map(x => [x.text, x.status]), [["Read", "done"], ["Fix", "pending"]]);
});

test("phone-only background card details never enter the model context", async (t) => {
  const h = await piSession(t, ({ index }) => index === 0
    ? call("job", { action: "start", command: "printf 'card-output-marker\\n'" }, "bg")
    : say("ok"), { tools: ["job"], extensions: [registerBackground] });
  await h.session.prompt("run it");
  await h.until(() => h.requests.some(r => JSON.stringify(r.messages).includes("Job 1: completed")));
  await h.session.agent.waitForIdle();
  const sent = JSON.stringify(h.requests.map(r => r.messages));
  const entry = h.session.sessionManager.getBranch().find(e => e.type === "custom_message" && e.customType === "phi-background");
  assert.equal(entry.details.truncated, false, "the phone card still receives structured details");
  assert.doesNotMatch(sent, /"truncated"|"fullOutputPath"/, "phone card fields stay out of model context");
  const completion = h.requests.at(-1).messages.find(m => JSON.stringify(m).includes("Job 1: completed"));
  assert.equal(completion.details, undefined, "the completion message reaches the model as text only");
});

