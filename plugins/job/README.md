# job

The `job` tool (start, output, stop): a shell command that keeps running while the session works; its end wakes the session. Pi's own `bash` stays as it is. Also registers the check clock's `check` tool (`shared/check-clock.ts`): the next check for everything open, in N minutes. Automatic checks run 30 and 60 minutes after work opens or concrete progress arrives, then the lead decides.

Memory guard (`memory.ts`): a job whose process tree (shell plus descendants, RSS) passes `knobs.jobs.warnGB` (4) warns its session once; past `knobs.jobs.killGB` (8) it is killed and its end message says why. Read every `knobs.jobs.everySeconds` (10). Process cap (brook 12-19): above 80% of `knobs.jobs.maxProcs` (64) processes in the tree it warns once; above the cap it is killed ('killed: 71 processes over the 64 cap').

Heavy slots (`slots.ts`, brook 12-19): at most `knobs.jobs.heavySlots` (2) heavy commands (npm ci/install/test, pnpm/yarn install, node --test, scripts/test*.mjs, pytest, vitest, playwright, jest) run at once across the Mac, jobs and plain `bash` alike. A slot is ~/.phi/slots/heavy-<n> (pid, session, command); a dead pid's slot is freed. A heavy job waits and tells its output and session who holds the slots; a heavy bash call waits up to its timeout (none: 600 s), then is blocked naming the holders; its result starts with 'waited N s for a heavy slot: held by ...' (Pi's tool_call hook cannot add output, so tool_result prepends it).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `adopt-running.ts`, `config.ts`, `index.ts`, `memory.ts`, `slots.ts`, `subagent-snapshot.ts`.

## Ownership

- **Writes:** a pid and a .json file per running job in `phi-jobs/` in the system temp folder, removed when the job ends; the heavy slots in ~/.phi/slots/.
- **Check:** `npm --prefix ~/.phi/live run doctor` (subagent config line); `node scripts/test.mjs tests/job/*.test.mjs`.
