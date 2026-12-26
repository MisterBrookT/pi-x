# health

`/health` shows how work and the Mac are doing. `/health` alone is the summary and names the other views. It is for brook only: no view is ever sent to the model. phi's Health page shows the same views (`scripts/health.mjs`).

## Read the numbers

- Every view is the last saved result and shows its time. The background run renews summary, dev, mac and repos about every 10 minutes, agents and rhythm every hour. `node plugins/health/dev-store.ts` renews dev now.
- **agents:** one line per session. Agent % is thinking plus reading and editing files. `ok` means 60% or more; below that the line names what the session waited on most. A wait is avoidable when it only repeated the poll before it, or when nothing else ran meanwhile and the next step did not use its result (the exact rule is on `avoidable` in `time-classify.ts`).
- **dev:** `main` is red from the first red run after the last green one. A nightly without a result file counts as red.
- The evening note is only a note. Nothing is blocked.

## When an alert comes

- An alert goes to the session that owns the check, never to 4u. The owners are in `~/.phi/config/owners.json` (format: `owners.ts`); a check that is not listed goes to the lead. Without that file nobody is told, and `/health` says so in red.
- The checks are in `runner.ts`, the memory and disk limits in `resources.ts`. A session whose own memory stays over 1.2 GB is told once per process (`session-memory.ts`). Run them once by hand: `node plugins/health/runner.ts`.
- A nightly failure keeps one issue per test file. At most 2 files a night are handed out, to the session that opened the PR that broke it, else to the repo's owner. Still broken 2 nights later, the lead is told once.
- The first full index of agent time runs by hand: `node plugins/health/time-store.ts [days]`.

Check: `node scripts/test.mjs tests/health/*.test.mjs`.
