# Models and accounts

Two layers (brook 12-09). The **model layer** is Auto only: it picks the model (`chain.ts`), and moves to the next model when the provider says every account is out. The **account layer** picks which login sends the request; it is the same path whether Auto chose the model or brook picked it (`route-log.ts` `accountOrder`, used by both providers). Auto keeps no accounts of its own, so a request on Auto's Opus and on a picked Opus behave the same. A failure moves only that session, to another account or the next model.

```mermaid
flowchart LR
  A[accounts.ts<br/>logins as data] --> D[route-decide<br/>one pure function]
  E[(route-event log<br/>failures)] --> D
  D --> P1[phi-anthropic<br/>Claude logins]
  D --> P2[phi-codex<br/>Codex CLI homes]
  P1 & P2 -- outcome --> E
```

| Part | File | Job |
|---|---|---|
| Rule | `plugins/account/route-decide.ts` | `decide(models, accounts, events, now, seats, session, spec, ask)` → model + account, interpreting config.json `routing`. No file, no clock: same inputs, same answer |
| Models | the current role’s ordered models, filtered by Pi scope | Order to try, top to bottom |
| Chain | `plugins/account/chain.ts` | Auto mode, failure log (`route-log.ts` only writer), context cap |
| Accounts | `plugins/account/accounts.ts` | Which logins exist, enabled, signed in as which email, last usage. Never picks |
| Claude | `plugins/phi-anthropic` | Ported from omp; reads Claude Code's credentials and renews them in place. Unofficial transport: may risk the account |
| Codex | `plugins/phi-codex` | Pi's Codex stream with the login per request; ChatGPT plans only |
| Fast | `plugins/fast-mode` | Priority tier per provider, persisted |
| Usage | `plugins/account/turns.ts` + `usage.ts` | Tokens per turn, tagged by trigger |

Context cap: `context-limit.json` (from the hub, default 350k); every physical model reads `min(real window, cap)`, including manual picks outside scope.

## Auto routing in detail

The rule is one strict config section, `routing` in `~/.phi/config.json` (defaults and schema in `plugins/account/routing-spec.ts`); `route-decide.ts` interprets it and hard-codes no rule. An unknown, missing or wrong-typed key is refused, naming the key; only `prefer_first` and `prefer_last` may be left out.

```json
{"provider":{"switch_when_locked_out":false},
 "account":{"keep_while_working":true,"spread_new_session":true,"spread_new_subagent":true,"next_on_limit":true,"skip_below_percent":5}}
```

**Provider.** Auto (`phi-auto/auto`) tries the current role’s ordered list in `models.yaml`, filtered by Pi’s `enabledModels` or `--models` and available auth. No scope configured means all available models may qualify; an empty or unresolved configured scope does not. Auto tries other accounts on the same model before switching models on quota exhaustion. If there is no eligible role entry, it stops and names the role. A direct pick retries accounts on that model only: on exhaustion it reports the error, keeps the model and effort, and suggests Auto. Role-derived sessions may still fall through their role list.

**Account.** The same rules for every provider:

| Key | On | Off |
|---|---|---|
| `keep_while_working` | a session keeps its account while it is usable (the prompt cache is per account) | every request re-picks |
| `spread_new_session` | a new session takes the usable account with the fewest live sessions; ties by config.json order | config.json order |
| `spread_new_subagent` | a subagent child (`PI_SUBAGENT_PARENT_SESSION`) spreads like a new session | it takes its parent's account |
| `next_on_limit` | only a session whose account hits a limit or login failure moves, to the fewest-sessions usable account | it does not move to another account of that provider |
| `skip_below_percent` | a new pick skips accounts with that % left or less, unless none other is usable | |

`prefer_first` and `prefer_last` list account ids to try before or after the others. They rank usable accounts above the rules in the table.

A live session = last request within `LIVE_MS` (30 min), read from phi.db kv `session-accounts`. There is no account pin. An account is usable when it is enabled, signed in, not denied, and signed in as its configured `email`.

### One decision

`decide(models, accounts, events, now, seats, session, spec, ask)` in `account/route-decide.ts` is the only place a model and account are chosen. It is a pure function: no file, no clock, no memory.

| Input | Where it comes from |
|---|---|
| models | Pi scope, grouped by provider |
| accounts | `accounts.ts`: on/off, signed in (as the right email), denied, last usage reading and when it was measured |
| events | phi.db log `route-event`: one row per reported failure, append-only |
| seats | phi.db kv `session-accounts`: the account each session last used, and when |
| session | this session's id |
| spec | config.json `routing` |
| ask | `locked` (a picked model), `parent` (a subagent's parent session) |

phi.db kv `route` is a printout of the last decision (model, account) for labels and people. Deleting or editing it changes nothing.

### How it moves

- **Down:** a limit or login failure that a provider reports for an account it really tried (`route-log.ts` `reportAnswer`). It is appended to the log at that moment, so it is kept when the next account answers, when the request is aborted, and whatever the error text says. It counts for that model, or for the whole account when the answer says the account itself is out. Timeouts and 5xx are never logged. The turn moves on only before any output; nothing is sent twice: only the failed reply is dropped, the user message and finished tool results stay.
- **Same accounts again:** a Claude account that hit a limit on one model is still tried on the next Claude model. An account at 0%, disabled, signed out, denied, or failed account-wide is skipped for every model.
- **Up:** never by the clock alone. A failure is over when a usage reading taken after the account's reset time shows quota. When the reset time has passed with no newer reading, the session reads usage itself (`usage-recheck.ts`, at most every 5 min), so a failing hub poll cannot keep an account out for days. A failure of an account that was since switched off or removed can get no reading; it ends at its reset time.
- **Old sessions:** each log line carries the code version (`ROUTER_V` in `route-log.ts`). A line from another version is ignored, so a session that has not reloaded cannot change the route.
- **No limit, no move:** a failure where no account reported a limit logs nothing. The same request is retried once without a notice; a second such failure in the turn is shown.
- **Fast mode:** a fast-mode rejection is not an account limit. The normal-speed retry goes to the same account and spends no extra attempt (11-13: this was the cause of a false "accounts are used up").
- **Picked models** (`/model`, Ctrl+P, the phone picker) keep their model: no fallback to another provider. Their accounts come from the same account layer as Auto's (`decide` with the model locked), so the session keeps its account, and a limit they hit goes to the same log, so Auto knows it too. When no account is usable, nothing is sent and the error says that no account is ready.

### Providers send and report

`plugins/phi-anthropic/stream.ts` and `plugins/phi-codex/index.ts` ask the account layer for the accounts in order (`accountOrder`), try each once, and report what each answered (`reportAnswer`). They never choose, skip or rest an account.

What an answer means is one table, `plugins/shared/route-outcome.ts` (cases in `tests/core/route-outcome.test.mjs`):

| Outcome | Examples | Effect |
|---|---|---|
| ok | 2xx | the account that answered is shown in the footer |
| limit | 429; 400/403 whose error says usage limit, credit balance, rate limit reached; Codex usage limit | logged for the model (for the account on a 5-hour or weekly claim); next account |
| auth | 401; organization denies OAuth; a login that cannot be read | logged for the account; next account |
| fast | fast mode rejected, incl. the fast-only 429 | same account again at normal speed; nothing logged |
| other | 5xx, 529, bad request, permission, a body that only mentions "quota" | the error is shown; nothing logged |

A limit waits until the time its answer named (`retry-after` or the reset header), 30 minutes when it named none or one already past. A login failure ends at its time, because usage cannot be read without a login; the next request then tries the account once more.

Check: `npm run smoke:live`; in phi, npm run doctor and node scripts/test-run.mjs --area models.

## Model by role

brook 12-18, after oh-my-pi's `modelRoles`: one table, `~/.phi/models.yaml` (`plugins/shared/role-models.ts`; created empty when missing). Each top-level key is a role (`desk`, `meta`, `plain`, `worker`, `scout`, or any role in the agent dir's `agents.config.ts`) with an ordered list of `provider/model-id[:thinking]`; the first signed-in model with quota left wins (the first signed-in one when all are out), so an entry for a provider brook has not signed in to is skipped. An invalid file shows an error and keeps the last valid role table.

An entry is `provider/id` (pinned) or `provider/family` (`phi-anthropic/opus`: the newest version signed in and in scope; brook 12-24). `enabledModels` takes the same form.

Precedence: `/model` in a session or a task's explicit `model` > the role's list > the parent's model (subagents) or the role's `agents.config.ts` model (a role not in the table; the file lives in the Pi agent dir). A session takes the table's model when a role is newly taken (`PHI_AGENT`, `/agent`, `/session <role>`) or a brand-new plain session starts; resume and `/reload` keep the session's model. A session that follows its role also takes it after a save in `/model` roles, and picks again before a turn, after a failed request, and when an earlier entry has quota again.

For example, `plain: [phi-codex/gpt-6.3-astra:low]` gives Auto one candidate when that model is available and in scope. If Pi’s scope also includes `anthropic/claude-opus-5-6` and Pi has native Anthropic auth, Opus 5.6 remains a manual pick; the example never adds it to Auto. No wrapper alias is implied.

## Pi's default model

Phi never writes `~/.pi/agent/settings.json` `defaultProvider` / `defaultModel`: Auto's fallback only changes the model of the request, and a role's model is set with `pi.setModel`, which does not persist (`tests/account/flow-never-writes-default.test.mjs`). Pi itself writes them on Ctrl+S in `/model` and when `/login` picks a model. A default provider Pi does not know (an old name from before the rename) is an error at session start that names the fix.
