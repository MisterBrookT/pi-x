# job

The `job` tool (start, output, stop): a shell command that keeps running while the session works; its end wakes the session. Pi's own `bash` stays as it is. Also registers the check clock's `check` tool (`shared/check-clock.ts`): the next check for everything open, in N minutes.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `adopt-running.ts`, `index.ts`, `subagent-snapshot.ts`.

## Ownership

- **Writes:** nothing of its own.
- **Check:** `npm run doctor` (subagent config line); `node scripts/test-run.mjs --area background/subagents`.
