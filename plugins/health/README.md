# health

Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message. Nothing is blocked; no override (brook 11-20).
CPU/memory monitor: `usage.ts` writes one `proc-usage` row a minute per Pix process (7-day keep); `npm run usage` prints it.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `report.ts`, `rules.ts`, `usage.ts`.

## Ownership

- **Writes:** ~/.pix/pix.db (kv `health-warned-hour`, log kinds `health`, `proc-usage`).
- **Check:** `node scripts/test-run.mjs --area health`.
