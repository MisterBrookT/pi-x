# pix-codex

The pix-codex provider: Pi's Codex models and stream, the login picked per request across local Codex CLI homes (ChatGPT plans only).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `codex-auth.ts`, `index.ts`, `usage.ts`.

## Ownership

- **Writes:** each Codex home's auth.json (token refresh), account picks/usage through plugins/account (~/.pix/accounts*.json).
- **Check:** `npm run doctor` (Pi version line); `node --test tests/pix-codex/index.test.mjs tests/background/flow-codex-align.test.mjs`.
