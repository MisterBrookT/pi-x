# health

Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message. Nothing is blocked; no override (brook 11-20).
CPU/memory monitor: `usage.ts` writes one `proc-usage` row a minute per Pix process (7-day keep); `npm run usage` prints it.
Load watchdog: `load-watch.ts` checks the 5-min load every 60 s; above cores x 1.0 for 10 min it adds one 4u item naming the top 3 processes and the pi session that started them. Once a day it flags a Simulator idle > 6 h with no sim dev server and a LaunchAgent in a restart loop.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `load-watch.ts`, `report.ts`, `rules.ts`, `usage.ts`.

## Ownership

- **Writes:** ~/.pix/pix.db (kv `health-warned-hour`, `health-load-watch`, log kinds `health`, `proc-usage`).
- **Check:** `node scripts/test-run.mjs --area health`.
