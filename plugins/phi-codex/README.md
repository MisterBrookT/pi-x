# phi-codex

Pi's Codex models, with the login picked per request from the local Codex homes. ChatGPT plans only.

One process at a time renews a login (`plugins/shared/renewal-lock.ts`). Two cases it cannot cover:

- **A process killed after OpenAI answered but before the login is written** loses the new refresh token. That account needs a new sign-in.
- **The Codex CLI does not take our lock.** If it renews at the same moment, its login is kept; if ours finishes first, the CLI's own refresh may be refused.

Check: `node --test tests/phi-codex/index.test.mjs tests/phi-codex/flow-renewal-lock.test.mjs tests/job/flow-codex-align.test.mjs`.
