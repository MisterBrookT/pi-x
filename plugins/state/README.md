# state

Session events (started, model, busy/idle, ended, one line per tool call, reload) to the one event log.
Read where the time went: `npm --prefix ~/.phi/live run agents -- <name>` (state/agents.ts).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`.

## Ownership

- **Writes:** ~/.phi/state/events (through state/).
- **Check:** `node --test tests/state-*.test.mjs`.
