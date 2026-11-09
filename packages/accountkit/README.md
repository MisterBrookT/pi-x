# AccountKit

Claude account inventory and bounded request rotation, independent of Pi and its UI. Pix supplies credential and HTTP adapters; Kaji reads the same routing files.

Requires Node 24. Run independently from this directory:

```sh
node cli.ts add work --label "Work"
# Run the printed CLAUDE_CONFIG_DIR command yourself to log in.
node cli.ts list
node cli.ts usage [--json] [--force]   # refresh and show % left, 5h/7d reset, cooling, ready
node cli.ts disable work
node cli.ts enable work
node cli.ts remove work
node --test
```

`add` creates a separate Claude profile and prints its login command. `remove` prunes its routing metadata but keeps its profile and Keychain login; it prints the credential-deletion command for you to run yourself. No command runs Claude or deletes credentials. `list` prints account metadata, not credentials. Import `index.ts` to use `plan()` and `attemptAccounts()`. Each planned account is tried at most once per pass. Quota and 401 can advance to the next account. The exact `oauth_not_allowed_for_organization` 403 can also advance for OAuth requests, but is not classified as quota. Other permission errors stop. Disabled or unready profiles and accounts with an OAuth organization denial less than six hours old are excluded. A global pin stays pinned and fails closed if unavailable; it never silently selects another account. There is no per-session pick (brook 11-09: one route, one account); `session-accounts.json` only records the account a session last ran on (`recordAccountUsed`/`lastAccountUsed`), and legacy session pins are dropped. A stale shared active pointer or session record naming an excluded or cooling account is removed when planning (a cooling account stays as a last-resort fallback). A profile is ready only with a real login: `.credentials.json`, or `.claude.json` carrying `oauthAccount` (Claude Code writes `.claude.json` before login too). `add` says whether the profile is already logged in. Quota cooling and usage-band ordering are unchanged.

State remains in `~/.pix` for compatibility with Kaji: account inventory, route, usage and the per-session record of the account used. `PIX_HOME` overrides that directory. `accounts-health.json` keeps the last status, classification and request ID per account, never tokens or response bodies. `onSuccess` lets the caller remember the working account. Share an `unavailable` set across transport retries to avoid replaying a denied organization within the same request.

Pix resolves authentication and polls subscription usage for every logged-in account (`refreshUsage`), at most once per 4 minutes each; one failure does not stop the others, and a reading with room left ends a stale cooldown. The current account may renew its token; others use their stored token only. Tokens with 120 seconds or less remaining are renewed through the existing bounded official Claude CLI flow. A per-account `claude-renew-<id>.lock` under `PIX_HOME` serializes renewal across processes, with a 60-second stale-lock threshold. Waiting callers reread credentials. CLI renewal can consume quota; this is not a new refresh-token implementation or a billing guarantee.

This package has no Pix imports or dependencies. Codex account rotation is not implemented here yet.
