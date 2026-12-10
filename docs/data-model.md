# Data model (phi-personal)

The personal plugins' data. The base's docs/data-model.md covers phi.db, config.json and the rest.

## 4u

4u keeps its state in `~/.phi/proactive/foryou.db`, its settings in `config.json`, and its round prompt in `prompt.md`. The daemon (`foryou/daemon.ts`) reads every source once per 10-min round, asks the model, and writes into `foryou.db` through `foryou/db.ts` (the only writer). The Mac strip and the phone read the same db.

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `foryou.db` (+wal) | SQLite WAL | items, people, every message read (+ brook's feedback), one row per round (problems, prompt, raw), per-source cursor + health, meta | `foryou/db.ts` only; hub watches the db and its wal (`hub.ts`) |
| `foryou.db` `chat_rules` | sqlite | chat rules (source_key -> show/mute) | `filtered.ts` `setRule` |

4u's settings (me, intervalSec, stripMax, wechatWorkGroups, sources) are `~/.phi/config.json` `foryou`; its model is `models.4u-round`. phi.db kv `fast` is a boolean, `tools` the overrides map, `strip` typed (booleans, numbers).
| `prompt.md` | markdown (hand-edited) | the round prompt template; placeholders `{{me}} {{now}} {{memory}} {{feedback}} {{history}} {{open}} {{messages}} {{lines}}`; seeded from `DEFAULT_PROMPT` if missing; read every round; its hash goes into `rounds.prompt_hash` | `round.ts` `readPromptTemplate`; `scripts/foryou-replay.mjs` |
| `daemon.log` | text | daemon log lines | `daemon.ts` |
| `memory.log` | text | what 4u learned about brook | `proactive-memory.ts` |

In-process only (no file): the Mac strip fold (`for-you-list.ts`; the phone keeps its own tap in localStorage; the phone's sidebar order is localStorage `phiRemoteOrder`, there are no session pins or line grouping; its chat cache is localStorage `phiS:<sessionId>` (session + cursor, newest 60 messages) with LRU list `phiSIdx`, 12 sessions; prompts waiting for the Mac are localStorage `phiOutbox` `[{cid, sid, text, body}]`), "later" holds (`live-strip.ts`), and the memory badge count (`memory-badge.ts`).

### foryou.db schema (`foryou/db.ts`)

**items**: one row per thing for brook, shown as one plain text row (no cards). Two writers (brook 12-05): channel items
(`source_key` `feishu:`/`wechat:`/`dingtalk:`/`gmail:`/`feishu-meeting:`/`docs-comments:`…) are made and closed by the round
model; `source` `health` items (`source_key` `health:<check id>`) only by the health runner (`health/runner.ts`). Session
notes (`source` = the session's name, e.g. `learn`) are added with the foryou tool and only brook closes them. Outside
senders write through the intake (`docs/method/4u-intake.md`): `source_key` `intake:<source>:<key>`, one open item per key.

- `id` 8-hex key · `title` the text · `status` open|done · `urgency` 0+
- `owner`, `owner_cwd` session working on it
- `source` chat name · `source_key` `kind:id` · `source_keys` json list of merged chats
- `who`, `verb` (`do` for doc comments) · `refs` json list of message ids
- `created`, `updated`, `closed`, `closed_why` (`brook ×` / `brook: …` = brook closed it; `expired` = its expiry passed; the weekly review counts brook's)
- `expires` ISO time the round model set (`''` = stays until done); the daemon closes passed ones as `expired`. Chat items default to 1 h after their last message; brook/session items have none
- `line` the item's line id (`''` = none), set by the round model; the strip keeps a line's rows together
- `extra` json: `count` and `last_seen` (health items: how many runs failed, the last one), `by` (the session that added it with the foryou tool), `lineOp` (line-op items) · index `items_open(status, created)`
- the card-era columns `draft`, `prepared_at`, `why`, `action`, `how_to_read`, `note` are dropped on open (empty since 11-25); meta `migrated_1205` records the one-time fold of old alert keys into `health:<id>`

**lines**: brook's lines of work (kinds of work), kept by the round model

- `id` slug key · `name` · `memory` the model's short note on what the line is · `status` active|retired · `created` · `merged_into` (line id when merged away)
- seeded once (`meta` `lines_seeded`) with kestrel, phd, phi, personal; no rules in code
- the round reply may `create` / `retire` / `merge` (moves items and sources) / `update_memory`; each op becomes a quiet strip item (who `4u`, `new line: X`…, `extra.lineOp`, expires in a day); brook's × on it undoes the op and closes it as `brook × (undid line op)`

**people**: who brook deals with (brook 12-01), `foryou/people.ts`; 4u writes them directly, no Save / Don't save

- `id` integer key · `name` (unique, case-insensitive, index `people_name`) · `aliases` json list of other names and Feishu/WeChat ids (`ou_…`, `oc_…`, `wxid_…`) · `background` short profile, 1-3 sentences, no dates or ids · `last_at` day of the last connection · `last_note` `<channel>: <one line>` · `updated_at`
- `people_alias(alias, person_id)` one row per alias, case-insensitive primary key (indexed lookups for 1000+ people); rewritten with the row
- a round (`round.ts applyRound`) sets `last_at`/`last_note` of every known person it read a message from (private chat: the chat id first, then the chat name; group: the sender's name or alias) and adds a person when an item is made for someone new (`who`, with the private chat id as an alias)
- read by: the round's memory (`memoryForPrompt`: the people the messages touch), the filter prompt's `person` (`forward.ts filterPrompt` with `dir`), the `foryou remember target=person` tool (writes), the `people` CLI (`people-cli.ts`, `npm run people:install` links `~/.local/bin/people`), the phone People list (`GET /api/foryou/people`)

**messages**: every message a round read, key `(source_key, id)`

- `id`, `source`, `source_key`, `time`, `sender`, `text`
- `verdict` what the round said · `item_id` the item it fed · `round` round id · `feedback` brook's should-pass / noise

**rounds**: one row per 10-min round

- `id`, `started`, `ended`, `dry` (1 = no writes)
- `sources_read`, `msgs_read`, `passed`, `dropped`
- `items_open`, `added`, `merged`, `closed`
- `errors` json · `model`, `model_ms`, `prompt_chars` · `problems` json (health shown in 4u) · `prompt`, `raw` (trace, pruned) · `prompt_hash` (12-hex sha256 of the `prompt.md` used) · `lines` json of the line ops applied

**sources**: `source_key`, `name`, `line` (the chat's line; set by seed or by its first item), `cursor_id`, `cursor_time`, `seen`, `last_ok`, `last_error`, `error_at`, `fails`, `fail_since`.
**meta**: `k`, `v` (small global values: last tick, weekly review, last prune, `model_error` = the 4u model step's current error streak {error, n}, read by the health runner; `migrated_1205`; `fda_asked` = when the checker asked once for Full Disk Access (opened the Settings pane + one 4u item); set = never asked again).

## Accounts & model routing

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `config.json` `accounts` | json (hand-edited; table above) | account list (an account left out is not routed; `crew` removed 12-05). `email`: the login it must be signed in as; a login signed in as another email is not usable and `/account` shows "signed in as X, expected Y" (`wrongLogin`) | `account/accounts.ts` via `core/config.ts` |
| `phi.db` kv `accounts-usage`, `accounts-health` | sqlite | last quota (`left`, `fiveHourLeft`/`sevenDayLeft` and their resets) + last answer per account (Kaji, `quota.py` read it); reason `dead` + `loginMtime` = the login was refused: not routable until its login file (auth.json / .credentials.json) changes, and the health runner's `accounts` check keeps one 4u item `health:accounts` with the re-login command open until it answers again | `account/accounts.ts`, `health/runner.ts` |
| Claude Code credential (keychain `Claude Code-credentials[-<hash>]` or `<configDir>/.credentials.json`) | json (Claude Code's) | a Claude login; `claudeAiOauth.loginEnded` / empty tokens / past `refreshTokenExpiresAt` = signed out. Phi refreshes it in place (merge, same item) and sets `loginEnded: "invalid_grant"` on a dead grant | `phi-anthropic/claude-auth.ts` |
| `phi.db` kv `session-accounts` | sqlite | account each session last ran on | `account/accounts.ts` |
| `phi.db` kv `route` | sqlite | current route printout (Kaji reads it); a stop has provider, model and account null, reason `Auto stopped` | `account/route-log.ts` |
| `phi.db` log `route-event` | sqlite | one row per account failure | `account/route-log.ts` |
| `phi.db` kv `model-pick`, `fast-fallbacks` | sqlite | model choice, fast-mode fallbacks | `account/model-sync.ts`, `core/fast-mode.ts` |
| `usage-turns.jsonl` | jsonl | one line per model turn | `account/usage.ts:59` |

## Health

| Store | Format | Holds | Writer / reader |
|---|---|---|---|
| `phi.db` kv `health-warned-hour`, log `health` | sqlite | last hour warned, warning log | `health/rules.ts` |
| `phi.db` kv `health-run-at` | sqlite | last health run (ms); the runner's checks `accounts`, `sources`, `4u-model`, `nightly`, `pi-bump`, `release`, `memory`, `disk` read kv `accounts-health`, foryou.db `sources` and meta `model_error`, kv `nightly`, kv `release-fetch-fails`/`relay-deploy-failed`; each failing check = one open 4u item `health:<id>` | `health/runner.ts` |
| `phi.db` log `proc-usage` | sqlite | CPU %, RSS, heap per Phi process once a minute, with session id/name, cwd; kept 7 days; `npm run usage` | `health/usage.ts` |
| `phi.db` kv `nightly` | sqlite | last nightly full run: head sha, failing tests, ok, `lastGreen` (head of the last green night), `text` (red: "main broke: <file> xN red since #PR (title); first: <test>: <error>; rerun: node --test <files>", the health item's text), `failures` ([{file, name, error, culprit}], tests red when rerun alone), `culprit` ({sha, pr, title} or {unknown}, bounded flake-aware bisect, scripts/culprit.mjs), `flaky`, `quarantined`, `bump` ({from, to, kept, broke, revertError}; only tried on a green main, `broke` = tests green on main that failed on the new pi); the night writes no 4u items, the health runner reads this | `scripts/nightly.mjs` / `health/runner.ts` |
| `phi.db` kv `brook-last-message` | sqlite (ms) | when brook last wrote (30-min online rule) | `core/ask-timeout.ts` |

(4u source health is the `sources` table in `foryou.db`, section 1.)

