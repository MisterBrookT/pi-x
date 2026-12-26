# editor

Smarter input box: completions, @mentions. `/model`, `/model <term>` and Ctrl+L go to plugins/model-roles first (Pi's when that plugin is off).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `smart-editor.ts`, `word-completion.ts`.

## Ownership

- **Writes:** nothing.
- **Check:** `node scripts/test.mjs tests/editor/*.test.mjs`.
