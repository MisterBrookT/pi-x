# pulse

`/pulse [week|day] [repo]`: where agent time goes (brook 12-08 as `/time`, renamed 12-14), so we know which workflow step to speed up. Read-only, display only ("only you", never sent to the model), same on the Mac and the phone. `/pulse usage`: slash command and phone action counts, 30 days.

- **One line per session** (brook 12-14), last 24 h by default (`week` = 7 days, `day` = today): name (pi's session name, else folder + id), wall (first call to last call end), agent % (model + files: read, edit, write), wait % (every `wait:*` + PR/CI cmds), run % (bash, local tests, commit hook, DGX ssh), verdict. The % are of the session's tracked time. Verdict: `ok` when agent >= 60% (brook's rule: more than 60% in the agent's own thinking and writing is healthy; most time on CI or waiting is bad), else the top 3 wait sources (`hours kind: command`). Sessions under 5 min are left out.

- Default: the last 4 weeks, hours per category per week, the % of the latest week, one stacked bar per week, and the top 5 avoidable wait sources (command pattern, count, hours). `week` = the last 7 days, `day` = today; any other word filters by repo (substring of the session cwd).
- Categories: model (toolResult -> next assistant message, under 600 s), files (read/edit/write), bash, local tests, commit hook, DGX ssh, PR/CI cmds, agents/user (subagent, chat, question, job, session, check; `background` in old logs), other tools, and waits (bash with `sleep N`, `--watch`, `gh run watch`), split into needed waits per kind (ci, deploy, dgx, tests, other) and one `avoidable` line.
- Wait kind = what the same command polls: `gh`/`pr` = ci, `/version`/release/deploy/live = deploy, `ssh`/`mk status` = dgx, a test command = tests, else other.
- Avoidable (exact rule, `classify.ts` `avoidable`): a wait is avoidable when
  1. overshoot: the previous tool call of the session was a wait of the same kind and both outputs are the same (last 200 chars, digits and spaces dropped), or
  2. idle: no other call of the session overlaps it, no `job` (`background` in old logs)/`subagent` call started in the 30 min before it, and the next call does not use the result (ci: gh/pr/git pull|fetch|log|merge; deploy: /version/release/deploy/live/curl/launchctl; dgx: ssh/mk/rsync/scp; tests: test/check commands or a file edit; `other` waits always count as used). No next call (the turn ended) = needed.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `classify.ts`, `store.ts`, `report.ts`. `/pulse` first indexes the session files changed in its range (incremental by byte offset), then reads the table. The first full index of real data runs by hand in the background: `node plugins/pulse/store.ts [days]`.

## Ownership

- **Writes:** ~/.phi/history.db tables `time_files` (with each session's name), `time_calls`, `time_pending`, `time_meta` (names kept from `/time`, so the index carries over).
- **Check:** `node --test tests/pulse/pulse.test.mjs`.
