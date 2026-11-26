# pix-anthropic

The Anthropic provider (ported from omp): Claude logins from ~/.claude / keychain, request shaping, and the phone's Accounts view.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `account-usage.ts`, `accounts-hub.ts`, `claude-auth.ts`, `fingerprint.ts`, `index.ts`, `stream.ts`.

## Ownership

- **Writes:** ~/.pix/claude-renew-*.lock (token renew lock), account picks/usage through plugins/account (~/.pix/accounts*.json).
- **Check:** `npm run doctor`; `node scripts/smoke-pix-anthropic.mjs`; `node scripts/test-run.mjs --area models`.
