# time

`/time [week|day] [repo]`: where agent time goes (brook 12-08), so we know which workflow step to speed up. Read-only, display only ("only you", never sent to the model), same on the Mac and the phone.

- Default: the last 4 weeks, hours per category per week, the % of the latest week, one stacked bar per week, and the top 5 avoidable wait sources (command pattern, count, hours). `week` = the last 7 days, `day` = today; any other word filters by repo (substring of the session cwd).
- Categories: model (toolResult -> next assistant message, under 600 s), files (read/edit/write), bash, local tests, commit hook, DGX ssh, PR/CI cmds, agents/user (subagent, chat, question, background), other tools, and waits (bash with `sleep N`, `--watch`, `gh run watch`), split into needed waits per kind (ci, deploy, dgx, tests, other) and one `avoidable` line.
- Wait kind = what the same command polls: `gh`/`pr` = ci, `/version`/release/deploy/live = deploy, `ssh`/`mk status` = dgx, a test command = tests, else other.
- Avoidable (exact rule, `classify.ts` `avoidable`): a wait is avoidable when
  1. overshoot: the previous tool call of the session was a wait of the same kind and both outputs are the same (last 200 chars, digits and spaces dropped), or
  2. idle: no other call of the session overlaps it, no `background`/`subagent` call started in the 30 min before it, and the next call does not use the result (ci: gh/pr/git pull|fetch|log|merge; deploy: /version/release/deploy/live/curl/launchctl; dgx: ssh/mk/rsync/scp; tests: test/check commands or a file edit; `other` waits always count as used). No next call (the turn ended) = needed.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `classify.ts`, `store.ts`, `report.ts`. `/time` first indexes the session files changed in its range (incremental by byte offset), then reads the table. The first full index of real data runs by hand in the background: `node plugins/time/store.ts [days]`.

## Ownership

- **Writes:** ~/.phi/history.db tables `time_files`, `time_calls`, `time_pending`, `time_meta`.
- **Check:** `node --test tests/time/report.test.mjs`.
