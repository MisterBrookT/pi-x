# background

Background commands.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `adopt-running.ts`, `index.ts`, `subagent-snapshot.ts`.

## Ownership

- **Writes:** nothing of its own.
- **Check:** `npm run doctor` (subagent config line); `node scripts/test-run.mjs --area background/subagents`.
