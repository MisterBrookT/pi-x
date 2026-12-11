# context

/context: what fills the context window.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `context-html.ts`, `context-usage.ts`, `image-tokens.ts`, `index.ts`, `open-browser.ts`.

## Ownership

- **Writes:** nothing (opens an HTML report from temp).
- **Check:** `node --test tests/context-*.test.mjs`.
