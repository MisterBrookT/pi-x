# AccountKit

The accounts as data: which Claude and Codex logins exist on this Mac, which are switched off, the pin, the last usage reading and the last answer of each. It never picks an account. Picking is one function, `plugins/core/route-decide.ts`, which takes this data as input.

Requires Node 24. Run independently from this directory:

```sh
node cli.ts add work --label "Work"
# Run the printed CLAUDE_CONFIG_DIR command yourself to log in.
node cli.ts list
node cli.ts usage [--json] [--force]   # refresh and show % left, 5h/7d reset, ready
node cli.ts disable work
node cli.ts enable work
node cli.ts remove work
node --test
```

`add` creates a separate Claude profile and prints its login command. `remove` prunes its routing metadata but keeps its profile and Keychain login; it prints the credential-deletion command for you to run yourself. No command runs Claude or deletes credentials. `list` prints account metadata, not credentials.

Files in `~/.pix` (`PIX_HOME` overrides the directory):

| File | What | Who writes |
|---|---|---|
| `accounts.json` | the accounts, switched off or not (their order breaks ties) | the CLI, the phone's Remove |
| `claude-route`, `codex-route` | the pin: `auto` or an account id | `setChoice`, Kaji |
| `accounts-usage.json` | last usage reading per account: % left, reset times, when it was read | `recordUsage` only |
| `accounts-health.json` | last status, classification and request ID per account; never tokens or bodies | `noteOutcome` |
| `session-accounts.json` | the account each session's last request ran on, and when; decide() reads it to keep a session on its account and to count live sessions per account | `recordAccountUsed` |

One process takes usage readings: the always-running hub service (`plugins/remote/hub/hub-service.ts`), every 5 minutes, each account at most once per 4 minutes; one failure does not stop the others. Sessions and Kaji only read the file. A reading matters beyond display: it is the only proof that an account which hit a limit has quota again. So the poll renews an expired login through the official Claude CLI, at most once an hour per account, and never touches a switched-off account. A per-account `claude-renew-<id>.lock` serializes renewal across processes.

An `accounts.json` that exists but cannot be read means no accounts, never the built-in defaults, so a switched-off account is not used by mistake.

This package imports only `state/` (the event log mirror).
