# job

The `job` tool runs a shell command in the background while the session works; its end wakes the session. Use it for anything long. `bash` is for commands you wait for.

The limits are `knobs.jobs` in `~/.phi/config.json` (defaults: `defaults.ts`).

- **Killed for memory or processes:** the end message says which limit. Run a smaller part, or raise the limit if the size is right.
- **"waited N s for a heavy slot":** installs and test suites share a few slots across the whole Mac, jobs and `bash` alike. The message names who holds them. Wait, or run fewer tests; a slot whose process is gone frees itself.

- **Pi crashed or restarted while a job ran:** the job goes on, with its memory and time limits. Open the session again and it follows the job, or tells its result. "lost" means that the job is gone and left no exit code.
- **The session never comes back:** an hour after the job ended, the health run names it to the owner once, with the path of its output.

A job's files are in `~/.pix/jobs/<session id>/<job>/` (`disk.ts`). Quitting Pi by hand stops its jobs; an update and `session restart` do not. A job that still waits for a heavy slot is told as "never started".

Check: `node scripts/test.mjs tests/job/*.test.mjs`.
