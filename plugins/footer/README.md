# footer

The Mac footer line (model, usage).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `footer.ts`, `index.ts`, `status-text.ts`, `strip-page.ts`.

## Ownership

- **Writes:** ~/.pi/agent/phi-footer.json.
- **Check:** `node --test tests/footer-*.test.mjs`.
