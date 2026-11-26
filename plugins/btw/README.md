# btw

/btw: a side chat forked from the running session.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `btw.ts`, `index.ts`.

## Ownership

- **Writes:** ~/.pix/btw-notes.md.
- **Check:** `node --test tests/btw/btw.test.mjs`.
