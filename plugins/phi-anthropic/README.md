# phi-anthropic

The Anthropic provider (ported from omp): Claude logins from ~/.claude / keychain, request shaping, and the phone's Accounts view.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `account-usage.ts`, `claude-auth.ts`, `fingerprint.ts`, `index.ts`, `stream.ts`.

## Models

The Claude model list is Pi's own catalog (`pi-ai dist/providers/data/anthropic.json`, dated snapshots left out): a Pi update brings new Claude models with no code change. `index.ts` keeps only Phi's differences (`OVERRIDES` by id, `EXTRA` models the catalog lacks) and adds the " (phi)" name suffix.

## Two names

The provider answers as `pi-anthropic` (new data gets it) and `phi-anthropic` (what older sessions and settings say), with the same models, login and stream (`plugins/shared/provider-ids.ts`). The second name resolves but is not in the model list. Pi refuses `--model <id>` without a provider when two signed-in providers have that id, so at such a start the second name is registered only once the session has begun. Logins belong to accounts, never to a provider name.

## Login renewal

A keychain read that fails (not "no such item") is tried once more after 0.3 s before the login counts as unreadable, which rests the account for 30 minutes.

`claude-auth.ts` refreshes a Claude login itself, as Claude Code does: within 5 minutes of expiry it POSTs the refresh token to `https://platform.claude.com/v1/oauth/token` (`PHI_CLAUDE_TOKEN_URL` overrides, for tests) and merges the new tokens into the same keychain item (or `.credentials.json`) Claude Code reads; no `claude` process runs. One renewal per account across processes (`claude-renew-<id>.lock`, `plugins/shared/renewal-lock.ts`, the same lock Codex uses). `invalid_grant` (not `account_on_hold`) means the login ended: it is marked `loginEnded` and the account reads as signed out. Reference to re-check when this breaks: oh-my-pi (`can1357/oh-my-pi`), `packages/catalog/src/compat/rules/auth/anthropic.kdl`.

## Ownership

- **Writes:** ~/.phi/claude-renew-*.lock (token renew lock), refreshed tokens into Claude Code's own credential (keychain item or .credentials.json), account picks/usage through plugins/account (phi.db kv).
- **Check:** `npm --prefix ~/.phi/live run doctor`; `node scripts/smoke-phi-anthropic.mjs`; `node scripts/test.mjs tests/phi-anthropic/*.test.mjs`.
