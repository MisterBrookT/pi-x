// @area tools @speed pr
// pi_docs: Pi's own documentation guidance (the <docs> section the OAuth system prompt leaves out), on demand.
// Deferred: never declared to the model by default; tool_search finds and loads it; an explicit off wins.
import test from "node:test";
import assert from "node:assert/strict";
import registerCapabilities from "../../plugins/core/capabilities.ts";
import registerTool from "../../plugins/core/tool.ts";
import registerPiDocs, { piDocsText } from "../../plugins/core/pi-docs.ts";
import { createToolSearchExtension } from "@earendil-works/pi-coding-agent";
import { piSession, call, say } from "../helpers/pi-session.mjs";

const settings = () => { const o = {}; return { read: () => ({ ...o }), update: c => { for (const [k, v] of Object.entries(c)) { if (v === undefined) delete o[k]; else o[k] = v; } return { ...o }; } }; };
const extensions = choices => [createToolSearchExtension(), pi => registerCapabilities(pi, choices), registerPiDocs, pi => registerTool(pi, choices)];
const tools = ["bash", "background", "goal", "tool_search", "pi_docs"];


test("only phi-anthropic OAuth drops <docs>; Pi's identity line stays; other providers get the full Pi prompt", async t => {
  const h = await piSession(t, () => say("done"), { extensions: extensions(settings()), tools });
  await h.session.prompt("hi");
  const p = h.requests[0].systemPrompt;
  // Structural: Pi words its identity line differently across versions (1.3 "expert coding assistant operating inside pi", 1.5 "coding assistant running inside pi"); we only require a first-line "You are ... inside pi" identity.
  const identity = p.split("\n")[0];
  assert.match(identity, /^You are .*\binside pi\b/, "non-Anthropic provider keeps the coding-agent identity");
  assert.match(p, /Pi documentation/, "and Pi's docs section");
  const { oauthSystemPrompt } = await import("../../plugins/phi-anthropic/stream.ts");
  const own = oauthSystemPrompt(p);
  assert.equal(own.split("\n")[0], identity, "OAuth keeps Pi's identity line");
  assert.doesNotMatch(own, /Pi documentation \(read only/, "OAuth drops the docs section");
  assert.equal(own, p.replace(/<docs>[\s\S]*?<\/docs>\n*/, "").trim(), "and nothing else");
});
