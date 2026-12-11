# fast-mode

Fast-mode toggle per session.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`.

## Ownership

- **Writes:** phi.db kv `fast`.
- **Check:** `node --test tests/core/flow-data-principle.test.mjs`.
