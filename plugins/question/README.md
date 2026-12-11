# question

The question tool (choices for brook).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `behavior.ts`, `index.ts`.

## Ownership

- **Writes:** nothing (reads ~/.phi/config.json knobs).
- **Check:** `node --test tests/question/index.test.mjs`.
