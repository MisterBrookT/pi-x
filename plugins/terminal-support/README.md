# terminal-support

Otty/kitty terminal capabilities and program status.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `close-tab.ts`, `index.ts`, `otty-kitty-sync.ts`, `program-status.ts`, `terminal-support.ts`.

## Ownership

- **Writes:** nothing.
- **Check:** `node --test tests/terminal-support/terminal-support.test.mjs`.
