// brook 2026-12-03 (test tiers): preloaded by scripts/test-run.mjs (--import) into each test file's processes; on exit
// appends {cpuMs, rssMb} (process.resourceUsage: user + system CPU, max RSS) to $PHI_USAGE_FILE. Never throws.
import { appendFileSync } from "node:fs";
const out = process.env.PHI_USAGE_FILE;
if (out) process.on("exit", () => {
  try { const u = process.resourceUsage(); appendFileSync(out, JSON.stringify({ pid: process.pid, cpuMs: (u.userCPUTime + u.systemCPUTime) / 1000, rssMb: u.maxRSS / 1024 }) + "\n"); } catch {}
});
