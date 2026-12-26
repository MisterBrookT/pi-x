# health

`/health` (brook 12-19: one home with subviews, replacing `/pulse`). Display only ("only you", never sent to the model); the same views on the page (+ menu > Health, `web/view.ts`, from GET `/api/health[/<view>[/<args>]]` served by `hub.ts`, relayed for the phone).
- Every view is read from its last saved result and shows its time ("as of 14:50"). The background health run works them out (`saved-views.ts`): summary, dev, mac and repos about every 10 min, agents and rhythm once an hour. phi.db keeps the last 3 per view. Agents is kept for all repos and each configured one; rhythm for 7, 14, 30 and 90 days.
- `/health`: one line each for dev, agents and mac, red first, with the subcommands. A red line when the installed `claude` is newer than the version phi-anthropic sends (`claudeCodeVersion`): the API may answer 400 `claude_code_version_too_old`.
- `/health dev`: one row per repo in `knobs.dev.repos` (`config.ts`; name and GitHub slug): CI (last 8 runs as dots, median/p90 duration and red count over 7 days, current state), PR open-to-merge median and merged per day (7 days), commits per day on main (7 days), nightly (the repo's night on GitHub; for phi until it has one, kv `nightly` plus its start line in ~/.phi/logs/nightly.log; others: a workflow named nightly, else `-`), main (red since the first red push run after the last green). From kv `health-dev`, refreshed by the health runner (`dev-store.ts refreshDev`, `gh run list`, `gh pr list`, `gh api commits`) every ~10 min; the title shows the cache age. `node plugins/health/dev-store.ts` refreshes now.
- `/health <repo>`: the last 15 runs, open PRs with age, the last merged with time to merge, a 14-day commit sparkline, the nightly's failed tests.
- `/health agents [week|day] [repo]`: where agent time goes (the old `/pulse`, rules below); `/health agents usage`: slash command and phone action counts, 30 days.
- `/health mac`: load 1/5/15, memory pressure, swap, and processes grouped to the session (proc-usage rows) or job (the job guard's pid files) that owns them through the process tree; unowned ones by command (`mac.ts`). A session goes by its chat board name (`phi/worker-2`), else its session name, else its folder.
- `/health rhythm [days]`: sleep, active hours and rhythm (`report.ts`, the old `/health [days]`).

Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message. Nothing is blocked; no override (brook 11-20).
CPU/memory monitor: `usage.ts` writes one `proc-usage` row a minute per Phi process (7-day keep); `npm --prefix ~/.phi/live run usage` prints it.
Health runner: `runner.ts` sends alerts to the owning session, not to 4u. Every ~10 min it runs the checks `config` (a bad config.json), `sources` (4u reads, incl. the Feishu chat list), `4u-model` (3 same errors in a row), `4u-daemon` (no finished round for 3 round intervals, at least an hour, of awake time), `msgsync` (its own `check`: a sync older than 90 min or a backup older than 48 h), `lost-messages` (once an hour: chat log messages of the last 24 h that never reached the receiver's session file), `nightly` (a red night that names no file), `pi-bump` (from kv `nightly`), `release-checks` (no release check finished for 30 min of awake time, kv `release-checked`; told once per outage), `release` (git fetch, relay deploy), `memory` (hub 12-14: opens on pressure critical, pressure warn held ~15 min, one process growing over 3 GB RSS in ~10 min (named: pid, command, GB, growth; top 10 by RSS from `ps` each run), or swap growing over 4 GB in ~30 min; swap used alone is not a trigger; closes after 3 good samples) and `disk` (data volume under 15 GB free, with the biggest Phi dirs and the swap file size; closes above 17 GB). Thresholds are named constants in `resources.ts`. Owned checks send a chat alert on failure and a fixed note on recovery. Run once by hand: `node plugins/health/runner.ts`.

Nights on GitHub: `github-nightly.ts` reads, for each repo in `knobs.dev.repos`, the newest finished run of `nightly.yml` on the default branch and its artifact `nightly` (`nightly.json`, made by the repo's `scripts/nightly.mjs`), each run once, into kv `nightly:<owner/repo>`. A run without that artifact is red. When the schedule has started nothing for 32 h (a run by hand does not count), the repo's owner is told, at most once a day, once the repo has had one such result. When GitHub cannot be reached the last night stays. phi's Mac night (kv `nightly`) counts until phi has a night on GitHub; the pi-x suite in it is ignored once pi-x has one.

Nightly failures: `nightly-issues.ts` keeps one issue per red test file (repo: `knobs.dev.issueRepo`), commented on each red night and reopened when it breaks again. The night hands out at most 2 files; each goes as one chat task to the live session that opened the culprit's PR, else to the repo's owner, else to the lead. A night on GitHub looks for no culprit, so the task says unknown. A new break still open 2 nights later is told to the lead once. Who that is, for repos and for each health alert, is the user's own `~/.phi/config/owners.json` (`owners.ts` has the format; a check that is not listed goes to the lead, one set to null to nobody); without it nothing is sent and `/health` says so in red.

## Agents (was /pulse)
`/health agents [week|day] [repo]`: where agent time goes (brook 12-08 as `/time`, renamed 12-14), so we know which workflow step to speed up. Read-only, display only ("only you", never sent to the model), same on the Mac and the phone. `/health agents usage`: slash command and phone action counts, 30 days.

- **One line per session** (brook 12-14), last 24 h by default (`week` = 7 days, `day` = today): name (pi's session name, else folder + id), wall (first call to last call end), agent % (model + files: read, edit, write), wait % (every `wait:*` + PR/CI cmds), run % (bash, local tests, commit hook, DGX ssh), verdict. The % are of the session's tracked time. Verdict: `ok` when agent >= 60% (brook's rule: more than 60% in the agent's own thinking and writing is healthy; most time on CI or waiting is bad), else the top 3 wait sources (`hours kind: command`). Sessions under 5 min are left out.

- Default: the last 4 weeks, hours per category per week, the % of the latest week, one stacked bar per week, and the top 5 avoidable wait sources (command pattern, count, hours). `week` = the last 7 days, `day` = today; any other word filters by repo (substring of the session cwd).
- Categories: model (toolResult -> next assistant message, under 600 s), files (read/edit/write), bash, local tests, commit hook, DGX ssh, PR/CI cmds, agents/user (subagent, chat, question, job, session, check; `background` in old logs), other tools, and waits (bash with `sleep N`, `--watch`, `gh run watch`), split into needed waits per kind (ci, deploy, dgx, tests, other) and one `avoidable` line.
- Wait kind = what the same command polls: `gh`/`pr` = ci, `/version`/release/deploy/live = deploy, `ssh`/`mk status` = dgx, a test command = tests, else other.
- Avoidable (exact rule, `classify.ts` `avoidable`): a wait is avoidable when
  1. overshoot: the previous tool call of the session was a wait of the same kind and both outputs are the same (last 200 chars, digits and spaces dropped), or
  2. idle: no other call of the session overlaps it, no `job` (`background` in old logs)/`subagent` call started in the 30 min before it, and the next call does not use the result (ci: gh/pr/git pull|fetch|log|merge; deploy: /version/release/deploy/live/curl/launchctl; dgx: ssh/mk/rsync/scp; tests: test/check commands or a file edit; `other` waits always count as used). No next call (the turn ended) = needed.

## How it is built

The first full index of real data runs by hand in the background: `node plugins/health/time-store.ts [days]`.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Evening mark: `healthStatus` puts one moon (☾) in the footer during the evening; `web.ts` gives it the tooltip "evening" on the phone page.
Files: `index.ts`, `home.ts` (the views), `view.ts` (sections, text), `dev.ts`, `github-nightly.ts`, `mac.ts`, `time-classify.ts`, `time-store.ts`, `time-report.ts` (agents), `hub.ts`, `config.ts`, `runner.ts`, `child.ts` (slow work in its own process), `resources.ts`, `report.ts`, `rules.ts`, `usage.ts`, `web.ts`.

## Ownership

- **Writes:** ~/.phi/phi.db (kv `health-warned-hour`, `health-run-at`, `health-memory` (warn streak, good streak, last ~30 min of swap and top-process RSS), `health-disk-alert`, `health-disk-dirs` (last folder sizes), `health-dev` (the dev cache), `nightly:<owner/repo>`, log kinds `health`, `proc-usage`).
~/.phi/history.db tables `time_files`, `time_calls`, `time_pending`, `time_meta` (the agents index).
- **Check:** `node scripts/test.mjs tests/health/*.test.mjs`.

`scripts/health.mjs [view] [argument]` prints a view as JSON for phi's Health page, the same body as `GET /api/health`. The terminal, the hub, the runner and this command may update the time index at the same time: `time-store.ts` reads a file's saved position under the write lock, so no row is saved twice.
