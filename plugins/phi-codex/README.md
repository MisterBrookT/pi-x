# phi-codex

The phi-codex provider: Pi's Codex models and stream, the login picked per request across local Codex CLI homes (ChatGPT plans only).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `codex-auth.ts`, `index.ts`, `usage.ts`.

## Ownership

- **Writes:** each Codex home's auth.json (token refresh; with `expect: {email, accountId}` a home holding another login, or a refresh answer for another login, is refused and nothing is written), account picks/usage through plugins/account (~/.phi/accounts*.json).
- **Check:** `npm run doctor` (Pi version line); `node --test tests/phi-codex/index.test.mjs tests/job/flow-codex-align.test.mjs`.
