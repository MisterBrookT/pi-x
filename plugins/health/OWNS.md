# health
Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message. Nothing is blocked; no override (brook 11-20).
Writes: ~/.pix/pix.db (kv `health-warned-hour`, log kinds `health`, `proc-usage`).
CPU/memory monitor: `usage.ts` writes one `proc-usage` row a minute per Pix process (7-day keep); `npm run usage` prints it.
Check: `node scripts/test-run.mjs --area health`.
