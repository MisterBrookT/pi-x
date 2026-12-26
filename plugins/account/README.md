# account

Everything about which login a request runs on: the accounts, their usage readings, and the routing rule.

## Routing rule

`routing-spec.ts` holds the rule as one strict config section (`~/.phi/config.json` `routing`, defaults there); `route-decide.ts` interprets it, hard-coding no rule (docs/method/models.md):

1. Provider: Auto tries the current role’s entries in `~/.phi/models.yaml`, in role order, limited to Pi’s available models and native scope. Each entry’s `:thinking` wins, otherwise the session’s effort is kept. No eligible entry means Auto stops; it never guesses a default. A manual pick stays on that model, even when all its accounts are exhausted.
2. Account: keep the session's account while working, spread new sessions and subagents over the fewest-sessions account, move on a limit or a refused login, skip accounts at or below `skip_below_percent`. `prefer_first` and `prefer_last` rank usable accounts above this.

A limit of one model blocks only that model on the account; when Auto stops over one, the message says which family is at its limit and which models still work.

Network failures (dropped, timed out or refused connections) are not account failures: `network-log.ts` writes them to phi.db log `network-failure` (provider, host, cause, error code, proxy yes or no, count) and routing never reads them. Repeats within an hour are counted, not one row each. See them with:

```sh
sqlite3 -readonly ~/.phi/phi.db "select datetime(at/1000,'unixepoch','localtime'), data from log where kind='network-failure' order by at desc limit 20"
```

There is no account pin. Failures go to phi.db log `route-event` (`route-log.ts`); kv `route` is only a printout. `chain.ts` is the Pi extension that asks `decide()` on every request; `context-cap.ts` caps context to the model's window; `usage-recheck.ts` reads usage when a limit's time has passed with no newer reading; `default-guard.ts` reports an unknown default provider.

## Accounts

The accounts as data: which Claude and Codex logins exist on this Mac, which are switched off, which email each must be signed in as, the last usage reading and the last answer of each. `accounts.ts` never picks an account; `route-decide.ts` takes this data as input.

Requires Node 24. From this directory:

```sh
node accounts-cli.ts add work --label "Work"
# Run the printed CLAUDE_CONFIG_DIR command yourself to log in.
node accounts-cli.ts list
node accounts-cli.ts usage [--json] [--force]   # refresh and show % left, 5h/7d reset, ready
node accounts-cli.ts disable work
node accounts-cli.ts enable work
node accounts-cli.ts remove work
```

`/account` (Mac TUI, and the phone, whose slash commands run Mac commands) prints one plain table of every active account, named by its login email (switched-off ones left out): kind, plan (Pro, Max 5x, Max 20x, Plus, Business: from the login itself), state (ok / signed out, also when the server refused the login and its file has not changed since), 5h and 7d % left with resets (a reading older than its window shows `- (12d old)`, never the old numbers; the account row says `stale: true` and `staleAge`), and the login end date with days left. It shows the saved readings at once, then refreshes the Claude and Google ones and shows the table again. It prints `CLAUDE_CONFIG_DIR=<dir> claude auth login` for each signed-out Claude account (`account-table.ts`).

A Claude login has a fixed end (~30 days after `claude auth login`; refreshing never extends it). `ready()` reads the stored credential read-only (`loginState`, cached 30 s): `loginEnded`, empty access and refresh tokens, or `refreshTokenExpiresAt` in the past mean signed out, so routing and the auth check skip it.

Sign in (brook 12-19, on phi#87's hub-owned tmux): a row that needs a login (signed out, wrong login, refused) carries `signIn`, a shell line the page runs as a terminal tab. It asks the hub (`POST /api/accounts/signin {"id"}`, loopback, hub token), which creates or reuses tmux session `signin-<id>` on `phi-hub` (cwd home) running the official login (`loginCommand`), and then only attaches (`tmux -L phi-hub attach -t =signin-<id>`). Only the hub creates sessions on its server. The route is on the relay list, so the phone can start a login too.

From the phone (brook 12-19, `signin.ts`): the login runs in its device form (Codex `--device-auth`: a URL and a one-time code; agy `--no-browser`: a URL, then a pasted code; Claude's `auth login` prints a URL and takes a pasted code). `GET /api/accounts/signin/<id>` reads the pane (`{running, done, url?, code?, tail, check?}`, tail = last 15 lines, token-like runs redacted); `POST /api/accounts/signin/<id>/input {text}` types one line (at most 4 KB, no newline) and Enter. Both are on the relay list.

After a login (its pane shows the end line, or the session is gone) one real call checks the account: the usage reading for Claude or Codex, `agy login --status` for Google. phi.db kv `account-check` keeps `{signinAt, at, ok, reason}`; the row gets `check`, and until a check passes it keeps `signIn` and says why in `problem`. A login the usage poll could not read for a login reason (phi.db kv `account-poll`, cleared by the next good reading) or a refused answer newer than the last good one shows as signed out, with `problem` (`login expired <date> (...)`, `login refused <date>`) and `signIn`.

Codex guard (brook 12-19: the ChatGPT desktop app signed in to `~/.codex`, then phi's apple dir, as another account, and phi renewed it). `~/.codex` is shared with the ChatGPT/Codex apps and the plain `codex` CLI, so no phi Codex account lives there: such an account (or one with no `dir`) is signed out with `problem` "shared with the ChatGPT app; sign in again to ~/.codex-<id>", and its sign-in creates `~/.codex-<id>` (empty, 0700), moves the account there in config.json (`writeAccounts`) and logs in there. Each Codex account carries an `email` pin: when missing, the first passed sign-in check records the login's email. A login as another email fails the sign-in (exit 3, the tmux session stays 60 s; the check's `state` is `wrongLogin`). Renewal (`codex-renew.ts`), the usage poll and the check pass the pin to `codexToken`, which refuses another login in the dir, or a refresh answer for another login, with "login in <dir> is <got>, expected <want>; not renewed" and writes nothing. Two accounts whose dirs hold the same ChatGPT account show "apple and crew hold the same login".

Google (Antigravity): one agy binary, `agy` on PATH, else `/opt/homebrew/bin/agy` (Homebrew's cask `antigravity-cli` owns it and its updates; there is no `~/.local/bin/agy`). `agyBinary()` resolves it, and the login and the check run that path. pi-agy-acp (the Pi bridge) looks in `~/.local/bin` and then PATH, so it finds the same one: Pi, the hub (`serviceEnv`) and the phi-hub tmux server all have `/opt/homebrew/bin` on PATH. No row when agy is not installed.

`add` creates a separate Claude profile and prints its login command. `remove` prunes its routing metadata but keeps its profile and Keychain login; it prints the credential-deletion command for you to run yourself. No command runs Claude or deletes credentials. `list` prints account metadata, not credentials.

In the Phi app these are in `~/.phi` (`PHI_HOME` overrides the directory): the list in `config.json`, the records in phi.db kv. Plain Pi keeps them in files under `<Pi agent dir>/extensions/account`.

| Record | What | Who writes |
|---|---|---|
| `config.json` `accounts` | the accounts, switched off or not (their order breaks ties) | the CLI, the phone's Remove |
| kv `accounts-usage` | last usage reading per account: % left, reset times, when it was read | `recordUsage` only |
| kv `accounts-health` | last status, classification and request ID per account; never tokens or bodies | `noteOutcome` |
| kv `session-accounts` | the account each session's last request ran on, and when; decide() reads it to keep a session on its account and to count live sessions per account | `recordAccountUsed` |

Each update of a shared record is one phi.db write transaction (`kvUpdate`, `store.ts` and `phi-host.ts`), so two processes keep each other's changes; plain Pi uses a lock per record.

The always-running hub service (`phi/plugins/remote/hub/hub-service.ts`) takes usage readings every 5 minutes, each account at most once per 4 minutes; one failure does not stop the others. `/account`, the CLI's `usage`, a sign-in check and a session whose limit time has passed (`usage-recheck.ts`) take one too. Kaji only reads them. A reading matters beyond display: it is the only proof that an account which hit a limit has quota again. The poll only reads stored logins and never renews. Renewal (brook 12-19, `claude-renew.ts`; the Mac gateway serves read-only copies of these logins): a hub job 1 min after start and then every 5 min renews each enabled Claude login whose access token ends within 30 min, routable or not (dead, organization denied), through `renewClaudeLogin` in `phi-anthropic/claude-auth.ts` (the direct OAuth refresh with its per-account `claude-renew-<id>.lock` and merge over what is stored). A login whose `.claude.json` email differs from the account's `email` is refused and nothing is written, and so is a refresh answer naming another email. A failure is retried on the next run; phi.db kv `claude-renew` keeps it and the row shows `renewal failed: <status>` with Sign in until a renewal or a new login. One log line per renewal or failure, never a token. Codex logins have the same job daily (`codex-renew.ts`, kv `codex-renew`), under the same kind of lock (`shared/renewal-lock.ts`), kept beside each auth.json.

A `config.json` that exists but cannot be read is an error, never the built-in defaults (a running Phi process keeps the last good one), so a switched-off account is not used by mistake.

## Usage readings

- Account % left: kv `accounts-usage` above (`node accounts-cli.ts usage`).
- Tokens per agent turn, tagged by what started it: `turns.ts` writes `~/.phi/usage-turns.jsonl` through `usage.ts`.
- API call cost and latency (Python, `mk usage`): lives in mlkit (`opskit/usagekit`, import `mlkit.usagekit`), its only user.

## Ownership

- **Writes:** ~/.phi/config.json accounts (CLI, the phone's Remove, sign-in); phi.db kv accounts-usage, accounts-health and session-accounts (accounts.ts), account-check and account-poll (signin.ts), kv route and log route-event (route-log.ts); ~/.phi/usage-turns.jsonl (usage.ts).
- **For phi:** `scripts/accounts.mjs` (`list`, `remove --id <id>`) prints the account rows as JSON, never a credential; its header has the arguments and exit codes.
- **Check:** `node scripts/test.mjs tests/account/*.test.mjs`; CLI `node plugins/account/accounts-cli.ts list`.

Google (agy, brook 12-19, `agy.ts`): /account and the Accounts row show it with its state, plan (pi-agy-acp's catalog.json `tier.name`, e.g. Google AI Pro) and Gemini quota from `agy usage --output-format json` (5h and weekly remaining with reset times; read by the hub's usage poll and by /account, at most once a minute; an old reading shows "-" with its age).
