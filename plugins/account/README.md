# account

Everything about which login a request runs on: the accounts, their usage readings, and the routing rule.

## Routing rule

One pure function, `route-decide.ts`, picks for every request:

1. The session's scoped models, top to bottom (none: the `main` then `fallback` roles of `core/models.ts`, overridable in `~/.phi/config.json` `models`); the first with a usable account.
2. Each session keeps one account while it works.
3. A new session (or one whose account hit a limit) takes the account with the fewest live sessions, skipping accounts with ≤5% left unless none other is usable.
4. A subagent child is its own session, so parallel subagents spread across accounts.
5. A phone pin (Accounts view, `claude-route` / `codex-route`) overrides all of the above.

Failures go to an append-only log (`route-log.ts`, `~/.phi/route-events.jsonl`); `route.json` is only a printout. `chain.ts` is the Pi extension that asks `decide()` on every request; `context-cap.ts` caps context to the model's window.

## Accounts

The accounts as data: which Claude and Codex logins exist on this Mac, which are switched off, the pin, the last usage reading and the last answer of each. `accounts.ts` never picks an account; `route-decide.ts` takes this data as input.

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

`/account` (Mac TUI, and the phone, whose slash commands run Mac commands) prints one plain table of every active account, named by its login email (switched-off ones left out): kind, state (ok / signed out), 5h and 7d % left with resets, and the login end date with days left. It refreshes stale Claude readings first and prints `CLAUDE_CONFIG_DIR=<dir> claude auth login` for each signed-out Claude account (`account-table.ts`).

A Claude login has a fixed end (~30 days after `claude auth login`; refreshing never extends it). `ready()` reads the stored credential read-only (`loginState`, cached 30 s): `loginEnded`, empty access and refresh tokens, or `refreshTokenExpiresAt` in the past mean signed out, so routing and the auth check skip it.

`add` creates a separate Claude profile and prints its login command. `remove` prunes its routing metadata but keeps its profile and Keychain login; it prints the credential-deletion command for you to run yourself. No command runs Claude or deletes credentials. `list` prints account metadata, not credentials.

Files in `~/.phi` (`PHI_HOME` overrides the directory):

| File | What | Who writes |
|---|---|---|
| `accounts.json` | the accounts, switched off or not (their order breaks ties) | the CLI, the phone's Remove |
| `claude-route`, `codex-route` | the pin: `auto` or an account id | `setChoice`, Kaji |
| `accounts-usage.json` | last usage reading per account: % left, reset times, when it was read | `recordUsage` only |
| `accounts-health.json` | last status, classification and request ID per account; never tokens or bodies | `noteOutcome` |
| `session-accounts.json` | the account each session's last request ran on, and when; decide() reads it to keep a session on its account and to count live sessions per account | `recordAccountUsed` |

One process takes usage readings: the always-running hub service (`plugins/remote/hub/hub-service.ts`), every 5 minutes, each account at most once per 4 minutes; one failure does not stop the others. Sessions and Kaji only read the file. A reading matters beyond display: it is the only proof that an account which hit a limit has quota again. So the poll renews an expired login (direct OAuth refresh in `phi-anthropic/claude-auth.ts`), at most once an hour per account, and never touches a switched-off account. A per-account `claude-renew-<id>.lock` serializes renewal across processes.

An `accounts.json` that exists but cannot be read means no accounts, never the built-in defaults, so a switched-off account is not used by mistake.

## Usage readings

- Account % left: `accounts-usage.json` above (`node accounts-cli.ts usage`).
- Tokens per agent turn, tagged by what started it: `turns.ts` writes `~/.phi/usage-turns.jsonl` through `usage.ts`. Report: `node usage-cli.ts`; rebuild from session logs: `node usage-backfill.ts`.
- API call cost and latency (Python, `mk usage`): lives in mlkit (`opskit/usagekit`, import `mlkit.usagekit`), its only user.

## Ownership

- **Writes:** ~/.phi/accounts.json, claude-route, codex-route, accounts-usage.json, accounts-health.json, session-accounts.json (accounts.ts); ~/.phi/usage-turns.jsonl (usage.ts); ~/.phi/route-events.jsonl and route.json (route-log.ts).
- **Check:** `node scripts/test-run.mjs --area models`; CLIs `node plugins/account/accounts-cli.ts list`, `node plugins/account/usage-cli.ts`.
