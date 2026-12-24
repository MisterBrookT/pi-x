# mermaid

Renders Mermaid diagrams in the terminal.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
`render.ts` draws the diagram and lays out one that is too wide again. Phi's chat page has its own copy; they share no data.

## Ownership

- **Writes:** nothing.
- **Check:** `node --test tests/mermaid/mermaid.test.mjs`.
