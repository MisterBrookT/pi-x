# mermaid

Renders Mermaid diagrams in the terminal.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`.

## Ownership

- **Writes:** nothing.
- **Check:** `node --test tests/core/mermaid.test.mjs`.
