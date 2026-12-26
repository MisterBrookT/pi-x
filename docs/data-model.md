# Data model (pi-x)

Where each store is, what it holds and who writes it. Paths in the last column are under `plugins/`. phi's own docs/data-model.md covers phi.db, config.json and the rest. When you add a store, add a row.

## 4u

Everything is in `~/.phi/proactive/`; the settings are `foryou` in `~/.phi/config.json`.

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `foryou.db` | sqlite | items, people, messages, rounds, sources, chat rules (tables: `foryou/db.ts`) | `foryou/db.ts`, `people.ts`, `filtered.ts` |
| `prompt.md` | markdown (hand-edited) | the round prompt, read every round; made if missing | `foryou/round.ts` |
| `daemon.log`, `memory.log` | text | the daemon's log; what 4u learned about brook | `foryou/daemon.ts`, `proactive-memory.ts` |

## Accounts & model routing

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `~/.phi/config.json` `accounts` | json (hand-edited) | the accounts, and the `email` each must be signed in as | `account/accounts.ts` |
| `phi.db` kv `accounts-usage`, `accounts-health` | sqlite | the last quota reading and the last answer per account; Kaji reads them | `account/accounts.ts` |
| Claude Code's credential (keychain, or `.credentials.json` in its folder) | json (Claude Code's) | a Claude login; we renew it in place and mark a dead one `loginEnded` | `phi-anthropic/claude-auth.ts` |
| `phi.db` kv `alert-sent`, `alert-sent-at`, `alert-sent-run`, `alert-started` | sqlite | what was sent to each owner and when, and when a sleeping owner was started | `chat/alert.ts` |
| `phi.db` kv `kept:<session>` | sqlite | messages a session has not saved yet; the row goes when it has them all | `shared/kept.ts` |
| `phi.db` kv `health-old-versions` | sqlite | the sessions already named for running an old Pi, pi-x or phi | `health/old-versions.ts` |
| `phi.db` kv `health-lost-messages` | sqlite | the lost-messages check: how far it looked, what waits, what was lost in 24 h | `health/lost-messages.ts` |
| `phi.db` kv `session-accounts` | sqlite | account each session last ran on | `account/accounts.ts` |
| `phi.db` kv `route` | sqlite | the last route, for people and Kaji; changing it changes nothing | `account/route-log.ts` |
| `phi.db` log `route-event` | sqlite | one row per account failure | `account/route-log.ts` |
| `phi.db` log `network-failure` | sqlite | dropped, timed out or refused connections, counted per hour and cause; routing never reads them | `account/network-log.ts` |
| `phi.db` kv `account-check`, `account-poll` | sqlite | the last check after a sign-in; logins the usage poll could not read | `account/signin.ts` |
| `phi.db` kv `claude-renew`, `codex-renew` | sqlite | the last failed renewal per account | `account/claude-renew.ts`, `account/codex-renew.ts` |
| `~/.phi/models.yaml` | yaml (hand-edited, and `/model`) | the model list per role | `shared/role-models.ts` |
| `~/.phi/models-apply.json`, `models-seen.json` | json | when each role was last saved; which models are signed in | `shared/role-models.ts`, `model-roles/seen.ts` |
| `~/.pi/agent/context-limit.json` | json (hand-edited) | the context limit, with `overrides` per model | read by `account/context-cap.ts` |
| session entry `phi-model-override` | Pi session file | a model picked in this session | `model-roles/apply.ts` |
| `phi.db` kv `fast`, `fast-fallbacks` | sqlite | fast mode on or off; when it was refused | `shared/fast-mode.ts` |
| `phi.db` kv `desk` | sqlite | the desk session and the one before | `agents/desk.ts` |
| `~/.phi/usage-turns.jsonl` | jsonl | tokens per model turn | `account/usage.ts` |

## Health

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `phi.db` kv `release-candidate`, `release-watch` | sqlite | phi's last release candidate and its watch result | phi's release job / `shared/release-status.ts` |
| `phi.db` kv `health-warned-hour`, log `health` | sqlite | last hour warned, warning log | `health/rules.ts` |
| `phi.db` kv `health-run-at` | sqlite | the last health run | `health/runner.ts` |
| `phi.db` log `proc-usage` | sqlite | CPU and memory per session once a minute, kept 7 days; `npm --prefix ~/.phi/live run usage` prints it | `health/usage.ts` |
| `phi.db` kv `nightly` | sqlite | phi's 04:00 job on the Mac: `head`, `at`, the Pi update (`bump`), `perf` | phi's 04:00 job / `health/runner.ts` |
| `phi.db` kv `nightly:<owner/repo>` (lowercase) | sqlite | the repo's last night on GitHub, what was handed out, and whether the schedule is late | `health/github-nightly.ts` |
| `phi.db` kv `health-nightly-issues`, `-at`, `-begun` | sqlite | the issue per red test file; the night last written and the one begun | `health/nightly-issues.ts` |
| `phi.db` kv `health-memory`, `health-disk-alert`, `health-disk-dirs`, `health-dev` | sqlite | the last memory samples, the disk alert and folder sizes, the dev view's cache | `health/runner.ts`, `health/child.ts`, `health/dev-store.ts` |
| `phi.db` kv `brook-last-message` | sqlite (ms) | when brook last wrote (30-min online rule) | `shared/presence.ts` |

## Sessions, history and files

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `~/.pi/agent/chat/<name>/me.json`, `inbox/` | json, files | a session's board entry, and the messages it has not read yet | `chat/chat.ts` |
| `~/.pi/agent/chat/log.md` | markdown | every chat message, in one transcript | `chat/chat.ts` / `health/lost-messages.ts` |
| `~/.pi/agent/phi-resume/` (`PHI_RESUME_DIR`) | files | markers for a turn cut by a reload or restart | `resume/index.ts` |
| `~/.phi/history.db` (`PHI_HISTORY_DB`) | sqlite | search index of past Pi sessions, and the tool-call times behind `/health` | `history/store.ts`, `health/time-store.ts` / `health/report.ts` |
| `~/.phi/artifacts/images/` (`PHI_IMAGE_DIR`) | images | what `generate_image` made | `image-gen/index.ts` |
| `~/.phi/runs/<id>.jsonl` | jsonl | a workflow run's log; only with workflows on | `agents/store.ts` |
| `~/.phi/boards/<name>.json`, `.png` | json, image | a board's strokes and its picture | `board/hub.ts` |
| `~/.phi/slots/heavy-<n>` | json | who holds a slot for a heavy command | `job/slots.ts` |
| `phi-jobs/` in the temp folder | files | a pid and a json file per running job, removed when it ends | `job/memory.ts` |
| `~/.pix/jobs/<session id>/<job>/` (`PIX_HOME`) | files | a job's command, pid, output and exit code; readable by you only; deleted 7 days after its result was told | `job/disk.ts`, `job/left.ts` |
| `~/.pix/releases/<commit>/`, `~/.pix/deps/<hash>/` | folders | one folder per kept version, with the provider names it registers in `.providers` (`--back` refuses a version without one the config names); the dependencies that versions with the same `package-lock.json` share, deleted with the last of them | `scripts/update.mjs` |
| `~/.pix/run/<pid>.json`, `~/.pix/follow.json`, `~/.pix/logs/merge-to-sessions.jsonl` | json | the pi-x and Pi version each session runs and whether something holds its reload, the follower's state, how long each version took | `update/index.ts`, `scripts/follow.mjs`, `update/times.ts` |
| `~/.pi/agent/extensions/subagent/config.json` | json | our settings for pi-subagents | `subagents/subagent-settings.ts` |
| session entries `phi-session-started`, `phi-session-done` | Pi session file | tracked sessions | `session/index.ts` |
| session entries `phi-agent`, `phi-run` | Pi session file | the session's role; a subagent's run token | `agents/index.ts`, `agents/run.ts` |
