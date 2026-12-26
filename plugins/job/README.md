# job

The `job` tool runs a shell command in the background while the session works; its end wakes the session. Use it for anything long. `bash` is for commands you wait for.

The limits are `knobs.jobs` in `~/.phi/config.json` (defaults: `defaults.ts`).

- **Killed for memory or processes:** the end message says which limit. Run a smaller part, or raise the limit if the size is right.
- **"waited N s for a heavy slot":** installs and test suites share a few slots across the whole Mac, jobs and `bash` alike. The message names who holds them. Wait, or run fewer tests; a slot whose process is gone frees itself.

Check: `node scripts/test.mjs tests/job/*.test.mjs`.
