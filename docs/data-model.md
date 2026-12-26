# Data model (pi-x)

The personal plugins' data. The base's docs/data-model.md covers phi.db, config.json and the rest.

## 4u

4u keeps its state in `~/.phi/proactive/foryou.db`, its settings in `config.json`, and its round prompt in `prompt.md`. The daemon (`foryou/daemon.ts`) reads every source once per round (every 10 min by default), asks the model when something is new, and writes into `foryou.db`. The Mac strip and the phone read the same db.

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `foryou.db` (+wal) | SQLite WAL | items, people, every message read (+ brook's feedback), one row per round (problems, prompt, raw), per-source cursor + health, meta | `foryou/db.ts`, people by `people.ts`; hub watches the db and its wal (`hub.ts`) |
| `foryou.db` `chat_rules` | sqlite | chat rules (source_key -> show/mute) | `filtered.ts` `setRule` |

4u's settings (me, intervalSec, wechatWorkGroups, sources) are `~/.phi/config.json` `foryou`; its model is `models.4u-round`. phi.db kv `fast` is a boolean, `tools` the overrides map, `strip` typed (booleans, numbers).
| `prompt.md` | markdown (hand-edited) | the round prompt template; placeholders `{{me}} {{now}} {{memory}} {{feedback}} {{history}} {{open}} {{messages}} {{lines}}`; seeded from `DEFAULT_PROMPT` if missing; read every round; its hash goes into `rounds.prompt_hash` | `round.ts` `readPromptTemplate`; `scripts/foryou-replay.mjs` |
| `daemon.log` | text | daemon log lines | `daemon.ts` |
| `memory.log` | text | what 4u learned about brook | `proactive-memory.ts` |

In-process only (no file): the Mac strip fold (`for-you-list.ts`; the phone keeps its own tap in localStorage; the phone's sidebar order is localStorage `phiRemoteOrder`, there are no session pins or line grouping; its chat cache is localStorage `phiS:<sessionId>` (session + cursor, newest 60 messages) with LRU list `phiSIdx`, 12 sessions; prompts waiting for the Mac are localStorage `phiOutbox` `[{cid, sid, text, body}]`), "later" holds (`live-strip.ts`), and the memory badge count (`memory-badge.ts`).

The foryou.db tables (items, lines, people, messages, rounds, sources, meta) are defined in `plugins/foryou/db.ts`.

## Accounts & model routing

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `config.json` `accounts` | json (hand-edited; table above) | account list (an account left out is not routed; `crew` removed 12-05). `email`: the login it must be signed in as; a login signed in as another email is not usable and `/account` shows "signed in as X, expected Y" (`wrongLogin`) | `account/accounts.ts` via `shared/config.ts` |
| `phi.db` kv `accounts-usage`, `accounts-health` | sqlite | last quota (`left`, `fiveHourLeft`/`sevenDayLeft` and their resets) + last answer per account (Kaji, `quota.py` read it); reason `dead` + `loginMtime` = the login was refused: not routable until its login file (auth.json / .credentials.json) changes, and `/account` shows it as signed out | `account/accounts.ts` |
| Claude Code credential (keychain `Claude Code-credentials[-<hash>]` or `<configDir>/.credentials.json`) | json (Claude Code's) | a Claude login; `claudeAiOauth.loginEnded` / empty tokens / past `refreshTokenExpiresAt` = signed out. Phi refreshes it in place (merge, same item) and sets `loginEnded: "invalid_grant"` on a dead grant | `phi-anthropic/claude-auth.ts` |
| `phi.db` kv `alert-sent`, `alert-sent-at`, `alert-sent-run`, `alert-started` | sqlite | alerts delivered to an owner agent (`<session>\n<key>` -> last text, when, and the source run it was about), so the same text is sent once (reminded every 4 h; an alert about a source run such as a nightly: once per run; memory, disk and a late nightly: at most once in 24 h, whatever the text), and when each asleep owner was last started (10 min cooldown) | `chat/alert.ts` |
| `phi.db` kv `kept:<session>` | sqlite | chat, job and subagent messages sent to a session that its file does not have yet; the row goes when the file has them all (`plugins/shared/kept.ts`) |
| `phi.db` kv `health-lost-messages` | sqlite | the lost-messages check: when it last looked, up to which message, the ones still waiting and the ones lost in the last 24 h (`plugins/health/lost-messages.ts`) |
| `phi.db` kv `session-accounts` | sqlite | account each session last ran on | `account/accounts.ts` |
| `phi.db` kv `route` | sqlite | current route printout (Kaji reads it); a stop has provider, model and account null, reason `Auto stopped` | `account/route-log.ts` |
| `phi.db` log `route-event` | sqlite | one row per account failure | `account/route-log.ts` |
| `phi.db` log `network-failure` | sqlite | dropped, timed out or refused connections, counted per hour and cause; routing never reads them | `account/network-log.ts` |
| `phi.db` kv `account-check`, `account-poll` | sqlite | the last check after a sign-in; logins the usage poll could not read | `account/signin.ts` |
| `phi.db` kv `claude-renew`, `codex-renew` | sqlite | the last failed renewal per account | `account/claude-renew.ts`, `account/codex-renew.ts` |
| `~/.phi/models.yaml` | yaml (hand-edited, and `/model`) | the model list per role | `shared/role-models.ts` |
| `~/.phi/models-apply.json`, `models-seen.json` | json | when each role was last saved; which models are signed in | `shared/role-models.ts`, `model-roles/seen.ts` |
| `~/.pi/agent/context-limit.json` | json (hand-edited) | the context limit, with `overrides` per model | read by `account/context-cap.ts` |
| session entry `phi-model-override` | Pi session file | a model picked in this session | `model-roles/apply.ts` |
| `phi.db` kv `fast-fallbacks` | sqlite | fast-mode fallbacks | `core/fast-mode.ts` |
| `phi.db` kv `desk` | sqlite | `{session, was}`: the desk session (one above every meta; "" = none) and the one before, whose metas move to a new desk | `agents/desk.ts` |
| `usage-turns.jsonl` | jsonl | one line per model turn | `account/usage.ts:59` |

## Health

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `phi.db` kv `release-candidate`, `release-watch` | sqlite | the follower’s last candidate and reason, and the stability watch result for the current live link. Missing evidence is unknown. | `phi/scripts/release-status.ts` / `health/host.ts` |
| `phi.db` kv `health-warned-hour`, log `health` | sqlite | last hour warned, warning log | `health/rules.ts` |
| `phi.db` kv `health-run-at` | sqlite | last health run (ms); the runner's checks `sources`, `4u-model`, `nightly`, `pi-bump`, `release`, `release-checks`, `memory`, `disk` read foryou.db `sources` and meta `model_error`, kv `nightly` and `nightly:<owner/repo>`, kv `release-fetch-fails`/`relay-deploy-failed`/`release-checked`; a failing check is a chat alert to its owner in `owners.json`, never a 4u item | `health/runner.ts` |
| `phi.db` log `proc-usage` | sqlite | CPU %, RSS, heap per Phi process once a minute, with session id/name, cwd; kept 7 days; `npm --prefix ~/.phi/live run usage` | `health/usage.ts` |
| `phi.db` kv `nightly` | sqlite | last nightly full run: head sha, failing tests, ok, `lastGreen` (head of the last green night), `text` (red: "main broke: <file> xN red since #PR (title); first: <test>: <error>; rerun: node --test <files>", the health item's text), `failures` ([{file, name, error, culprit}], tests red when rerun alone), `culprit` ({sha, pr, title} or {unknown}, bounded flake-aware bisect, scripts/culprit.mjs), `flaky`, `quarantined`, `bump` ({from, to, url, kept, why?}: the pi update, and why it did not go in; phi #317); the night writes no 4u items, the health runner reads this | `phi/scripts/nightly.mjs` / `health/runner.ts`; not read once phi has a night on GitHub, its `personal` package not once pi-x has |
| `phi.db` kv `nightly:<owner/repo>` (lowercase) | sqlite | the repo's last night on GitHub: `run` (the run read last, `id:attempt`), `night` (nightly.json: `sha`, `at`, `ok`, `files`, `breaks`, `flaky`, `known`, `problem`; plus `url`, `ms`, `handout`), `handed` (breaks handed out and not green since), `late` (what is wrong with the schedule) | `health/github-nightly.ts` |
| `phi.db` kv `health-nightly-issues`, `health-nightly-issues-at`, `health-nightly-issues-begun` | sqlite | the issue and red nights per test file; the night last written and the one begun. The last two are per night: the plain key is phi's Mac night, `<key>:<owner/repo>` a night on GitHub | `health/nightly-issues.ts` |
| `phi.db` kv `health-memory`, `health-disk-alert`, `health-disk-dirs`, `health-dev` | sqlite | the last memory samples, the disk alert and folder sizes, the dev view's cache | `health/runner.ts`, `health/child.ts`, `health/dev-store.ts` |
| `phi.db` kv `brook-last-message` | sqlite (ms) | when brook last wrote (30-min online rule) | `shared/presence.ts` |

(4u source health is the `sources` table in `foryou.db`, section 1.)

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
| `~/.pix/run/<pid>.json`, `~/.pix/follow.json`, `~/.pix/logs/merge-to-sessions.jsonl` | json | the version each session runs, the follower's state, how long each version took | `update/index.ts`, `scripts/follow.mjs`, `update/times.ts` |
| `~/.pi/agent/extensions/subagent/config.json` | json | our settings for pi-subagents | `subagents/subagent-settings.ts` |
| session entries `phi-session-started`, `phi-session-done` | Pi session file | tracked sessions | `session/index.ts` |
| session entries `phi-agent`, `phi-run` | Pi session file | the session's role; a subagent's run token | `agents/index.ts`, `agents/run.ts` |
