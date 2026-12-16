#!/usr/bin/env node
// brook 11-12 (via 4u): "three bugs today passed tests but were wrong live" (e.g. claude_code_version_too_old, a 400).
// npm run smoke:live: one real one-word prompt to each model in Auto's order (the Pi scope) through Phi's own provider plugins,
// one line per model, exit 1 when any fails. Paid calls (three one-word prompts); run by hand, never on reload.
// The model-chain plugin is NOT loaded: a fallback to the next model would hide the broken one.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const PROMPT = "Reply with exactly one word: OK";
const PROVIDERS = ["plugins/phi-anthropic/index.ts", "plugins/phi-codex/index.ts"];

/** The pi command for one model: only the Phi provider plugins, no session, no skills, no context files. */
export const smokeArgs = model => ["--no-extensions", ...PROVIDERS.flatMap(p => ["--extension", resolve(root, p)]),
  "--no-session", "--no-skills", "--no-context-files", "--print", "--model", model, "--thinking", "minimal", PROMPT];

/** One run's verdict. ok only when pi exited 0 and the answer is the word OK; a 4xx is named as such. */
export function verdict(model, { status, stdout = "", stderr = "", timedOut = false, ms = 0 }) {
  const out = `${stdout}\n${stderr}`.trim(), secs = `${(ms / 1000).toFixed(1)}s`;
  const answered = /^\W*ok\W*$/i.test(stdout.trim());
  if (status === 0 && answered) return { ok: true, line: `ok     ${model}  ${secs}` };
  // The model answered, but pi --print did not exit and was killed: the model is fine live; the hang is said, not hidden.
  if (timedOut && answered) return { ok: true, line: `ok     ${model}  answered, but pi did not exit (killed after ${secs})` };
  const code = out.match(/\b(4\d\d)\b(?!\s*ms)/)?.[1];
  // The most specific error name: "claude_code_version_too_old" over the generic "invalid_request_error".
  const names = out.match(/\b[a-z]+(?:_[a-z]+){1,6}\b/g)?.filter(n => /_(error|too_old|exceeded|invalid|not_found|expired|denied)$/.test(n)) ?? [];
  const name = names.find(n => !/^(invalid_request|authentication|permission|not_found|rate_limit|api|overloaded)_error$/.test(n)) ?? names[0];
  const why = timedOut ? "timed out" : code || name ? `${code ? `HTTP ${code}` : "error"}${name ? ` ${name}` : ""}` : status === 0 ? "wrong answer" : `exit ${status}`;
  const detail = out.replace(/\s+/g, " ").slice(0, 200);
  return { ok: false, line: `ERROR  ${model}  ${why}${detail ? `  ${detail}` : ""}` };
}

export function report(verdicts) {
  const bad = verdicts.filter(v => !v.ok).length;
  return { exitCode: bad ? 1 : 0, text: [...verdicts.map(v => v.line), bad ? `smoke:live FAILED: ${bad} of ${verdicts.length} models` : `smoke:live ok: ${verdicts.length} models`].join("\n") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { createJiti } = await import("jiti");
  const chain = (await createJiti(import.meta.url).import("../plugins/account/chain.ts")).config().chain;
  const verdicts = chain.map(model => {
    const t0 = Date.now();
    const r = spawnSync("pi", smokeArgs(model), { encoding: "utf8", timeout: 45_000, cwd: root });
    const v = verdict(model, { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", timedOut: r.error?.code === "ETIMEDOUT", ms: Date.now() - t0 });
    console.log(v.line);
    return v;
  });
  const { exitCode, text } = report(verdicts);
  console.log(text.split("\n").at(-1));
  process.exitCode = exitCode;
}
