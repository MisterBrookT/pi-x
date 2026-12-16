# health

Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message. Nothing is blocked; no override (brook 11-20).
CPU/memory monitor: `usage.ts` writes one `proc-usage` row a minute per Phi process (7-day keep); `npm run usage` prints it.
Health runner: `runner.ts` sends alerts to the owning session, not to 4u. Every ~10 min it runs the checks `accounts` (dead ChatGPT logins), `sources` (4u reads, incl. the Feishu chat list), `4u-model` (3 same errors in a row), `nightly`, `pi-bump` (from kv `nightly`) `release` (git fetch, relay deploy), `memory` (hub 12-14: opens on pressure critical, pressure warn held ~15 min, one process growing over 3 GB RSS in ~10 min (named: pid, command, GB, growth; top 10 by RSS from `ps` each run), or swap growing over 4 GB in ~30 min; swap used alone is not a trigger; closes after 3 good samples) and `disk` (data volume under 15 GB free, with the biggest Phi dirs and the swap file size; closes above 17 GB). Thresholds are named constants in `resources.ts`. Owned checks send a chat alert on failure and a fixed note on recovery. Run once by hand: `node plugins/health/runner.ts`.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Evening mark: `healthStatus` puts one moon (☾) in the footer during the evening; `web.ts` gives it the tooltip "evening" on the phone page.
Files: `index.ts`, `runner.ts`, `resources.ts`, `report.ts`, `rules.ts`, `usage.ts`, `web.ts`.

## Ownership

- **Writes:** ~/.phi/phi.db (kv `health-warned-hour`, `health-run-at`, `health-memory` (warn streak, good streak, last ~30 min of swap and top-process RSS), `health-disk-alert`, log kinds `health`, `proc-usage`)..
- **Check:** `node scripts/test-run.mjs --area health`.
