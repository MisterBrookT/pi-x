# account

Which logins exist, how much each has left, and which one a request uses. How the choice works: `docs/method/models.md`.

## Accounts by hand

```sh
cd plugins/account
node accounts-cli.ts list
node accounts-cli.ts usage [--json] [--force]   # refresh, then % left and reset times
node accounts-cli.ts add work --label "Work"    # prints the login command; run it yourself
node accounts-cli.ts disable work
node accounts-cli.ts enable work
node accounts-cli.ts remove work                # keeps the login; prints how to delete it
```

It never prints a token and never logs in or out by itself. A `config.json` that cannot be read is an error, never the defaults, so a switched-off account is not used by mistake.

## When an account does not work

`/account` shows every active account with its state, what is left and when the login ends.

| It says | What to do |
|---|---|
| signed out, login expired or refused | Sign in from the row, on the Mac or the phone. A Claude login ends about 30 days after `claude auth login`; renewing never extends that |
| signed in as X, expected Y | Sign in with the right account. Nothing is renewed or written until then |
| shared with the ChatGPT app | Sign in from the row; it makes a Codex home of its own (below) |
| renewal failed | It tries again by itself. If it stays, sign in |
| `-` with an age | The last reading is older than its window. `usage --force` reads again |

After a sign-in one real call checks the account; until it passes the row keeps the reason.

**Every Codex account needs its own home (`~/.codex-<id>`).** The ChatGPT app and the plain `codex` command share `~/.codex`. The app once signed in there as another account, and phi renewed the wrong login.

**Google:** `agy` on PATH, else `/opt/homebrew/bin/agy`. Homebrew installs and updates it. Without it there is no row.

## Network failures

They say nothing about an account, so routing never reads them. To see them:

```sh
sqlite3 -readonly ~/.phi/phi.db "select datetime(at/1000,'unixepoch','localtime'), data from log where kind='network-failure' order by at desc limit 20"
```

For phi, `scripts/accounts.mjs` prints the account rows as JSON. Check: `node scripts/test.mjs tests/account/*.test.mjs`.
