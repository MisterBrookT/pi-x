# Models and accounts

Two layers:

- **The model layer is Auto.** It takes the first usable model of the session's role list, and moves to the next one when every account of the provider is out.
- **The account layer picks the login that sends the request.** It works the same whether Auto or brook picked the model.

A failure moves only that session. All of it is one pure function, `decide()` in `plugins/account/route-decide.ts`: same inputs, same answer. Its rule is `routing` in `~/.phi/config.json` (keys and defaults: `plugins/account/routing-spec.ts`).

```mermaid
flowchart LR
  A[accounts.ts<br/>logins as data] --> D[route-decide<br/>one pure function]
  E[(route-event log<br/>failures)] --> D
  D --> P1[phi-anthropic<br/>Claude logins]
  D --> P2[phi-codex<br/>Codex CLI homes]
  P1 & P2 -- outcome --> E
```

## Auto or a picked model

With `plain: [phi-codex/gpt-6.3-astra:low]` in `~/.phi/models.yaml`, Auto has one candidate. If Pi also offers `anthropic/claude-opus-5-6`, you can pick it with `/model`, but Auto never uses it.

- **Auto** stops and names the role when nothing in its list is usable. It never guesses a model.
- **A picked model** stays picked. It tries every account of that provider, then reports the error and suggests Auto.

How to write the role lists: `plugins/model-roles/README.md`.

## Why it moves, and when it comes back

- **Only what an account really answered counts:** a limit, or a refused login (`plugins/shared/route-outcome.ts` has the table). Timeouts, dropped connections and server errors say nothing about an account, so they never move it.
- **A session keeps its account while it works,** because the prompt cache belongs to the account. New sessions spread over the accounts.
- **A limit is over only when a new usage reading shows quota.** The clock alone is no proof: a reset time can pass while the account is still blocked. When it passes without a reading, the session reads usage itself.
- **Fast mode refused is not a limit.** The request goes again to the same account at normal speed. Counting it as a limit once gave a false "accounts are used up".
- **Nothing is sent twice:** a turn moves on only before any output.

## Pi's default model

Phi never writes Pi's `defaultProvider` or `defaultModel`; Pi does, on Ctrl+S in `/model` and at `/login`. An error about an unknown default provider at session start names the fix.

Check: `npm run smoke:live` and `node scripts/test.mjs tests/account/*.test.mjs`.
