// @area models @speed fast
// brook 11-12 (via 4u): "launch all jobs tonight": a small live smoke, because three bugs passed tests but were wrong
// live. `npm run smoke:live` sends one real one-word prompt per DEFAULT_CHAIN model; this tests its logic only
// (no network): one line per model, a 4xx is named and fails loudly, and a fallback cannot hide a broken model.
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { verdict, report, smokeArgs, PROMPT } from "../scripts/smoke-live.mjs";

test("ok only when pi exits 0 and answers the one word", () => {
	assert.deepEqual(verdict("a/m", { status: 0, stdout: "OK\n", ms: 1234 }), { ok: true, line: "ok     a/m  1.2s" });
	assert.equal(verdict("a/m", { status: 0, stdout: "OK.\n" }).ok, true);
	const wrong = verdict("a/m", { status: 0, stdout: "I cannot do that" });
	assert.equal(wrong.ok, false); assert.match(wrong.line, /^ERROR  a\/m  wrong answer/);
	assert.match(verdict("a/m", { status: null, timedOut: true }).line, /^ERROR  a\/m  timed out/);
	assert.match(verdict("a/m", { status: 1, stderr: "boom" }).line, /^ERROR  a\/m  exit 1  boom/);
	// 11-12: pix-codex answers OK but `pi --print` never exits. The model works; the line says so and names the hang.
	assert.deepEqual(verdict("a/m", { status: null, stdout: "OK\n", stderr: "Warning: x", timedOut: true, ms: 45000 }), { ok: true, line: "ok     a/m  answered, but pi did not exit (killed after 45.0s)" });
});

test("a 4xx is named and fails loudly (11-12: claude_code_version_too_old)", () => {
	const v = verdict("pix-anthropic/claude-fable-5-2", { status: 1, stderr: '400 {"type":"error","error":{"type":"invalid_request_error","message":"claude_code_version_too_old: upgrade"}}' });
	assert.equal(v.ok, false);
	assert.match(v.line, /^ERROR  pix-anthropic\/claude-fable-5-2  HTTP 400 claude_code_version_too_old/);
	assert.equal(v.line.includes("\n"), false, "one line per model");
	// even when pi exits 0 with the error text as its output
	assert.equal(verdict("a/m", { status: 0, stdout: "Error: 401 authentication_error" }).ok, false);
	const r = report([{ ok: true, line: "ok     a/m  1.0s" }, v]);
	assert.equal(r.exitCode, 1); assert.match(r.text, /smoke:live FAILED: 1 of 2 models$/);
	assert.equal(report([{ ok: true, line: "x" }]).exitCode, 0);
});

test("each model is asked directly: Pix's provider plugins only, never the fallback chain; three models, one-word prompt", () => {
	const args = smokeArgs("pix-codex/gpt-6.1-sol");
	assert.ok(args.includes("--no-extensions") && args.includes("--no-session") && args.includes("--print"));
	assert.ok(args.some(a => a.endsWith("plugins/pix-anthropic/index.ts")) && args.some(a => a.endsWith("plugins/pix-codex/index.ts")));
	assert.equal(args.some(a => /model-chain/.test(a)), false, "a fallback would hide the broken model");
	assert.equal(args[args.indexOf("--model") + 1], "pix-codex/gpt-6.1-sol");
	assert.equal(args.at(-1), PROMPT); assert.ok(PROMPT.length < 40);
	const chain = readFileSync(new URL("../plugins/model-chain/index.ts", import.meta.url), "utf8").match(/DEFAULT_CHAIN = \[(.*?)\]/)[1].split(",");
	assert.equal(chain.length, 4, "one prompt for each fallback model");
	assert.match(readFileSync(new URL("../package.json", import.meta.url), "utf8"), /"smoke:live": "node scripts\/smoke-live.mjs"/);
});
