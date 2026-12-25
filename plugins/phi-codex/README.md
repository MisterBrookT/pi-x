# phi-codex

The phi-codex provider: Pi's Codex models and stream, the login picked per request across local Codex CLI homes (ChatGPT plans only).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `codex-auth.ts`, `index.ts`, `usage.ts`.

## Login renewal

A login within 5 minutes of its end is renewed by one process at a time: `codexToken` takes `auth.json.renew.lock` in the Codex home (`plugins/shared/renewal-lock.ts`, the same lock Claude uses), re-reads auth.json, refreshes and writes. A dead owner's lock is taken over at once. A caller that aborts stops waiting, but a refresh already sent is still saved.

Not covered: a process killed after OpenAI answered but before the write loses the new refresh token, so that account needs a new sign-in. The Codex CLI does not take this lock. If it renews at the same moment, its login is kept; if ours finishes first, the CLI's own refresh may be refused.

## Ownership

- **Writes:** each Codex home's auth.json and auth.json.renew.lock (token refresh; with `expect: {email, accountId}` a home holding another login, or a refresh answer for another login, is refused and nothing is written), account picks/usage through plugins/account (~/.phi/accounts*.json).
- **Check:** `npm --prefix ~/.phi/live run doctor` (Pi version line); `node --test tests/phi-codex/index.test.mjs tests/phi-codex/flow-renewal-lock.test.mjs tests/job/flow-codex-align.test.mjs`.
