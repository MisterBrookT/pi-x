# job

The `job` tool (start, output, stop): a shell command that keeps running while the session works; its end wakes the session. Pi's own `bash` stays as it is. Also registers the check clock's `check` tool (`shared/check-clock.ts`): the next check for everything open, in N minutes.

Memory guard (`memory.ts`): a job whose process tree (shell plus descendants, RSS) passes `knobs.jobs.warnGB` (4) warns its session once; past `knobs.jobs.killGB` (8) it is killed and its end message says why. Read every `knobs.jobs.everySeconds` (10).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `adopt-running.ts`, `config.ts`, `index.ts`, `memory.ts`, `subagent-snapshot.ts`.

## Ownership

- **Writes:** nothing of its own.
- **Check:** `npm run doctor` (subagent config line); `node scripts/test-run.mjs --area job/subagents`.
