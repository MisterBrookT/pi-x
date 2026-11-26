# history

history_search over past Pi sessions.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `store.ts`.

## Ownership

- **Writes:** ~/.pix/history.db (SQLite index of ~/.pi/agent/sessions).
- **Check:** `node --test tests/history/store.test.mjs`.
