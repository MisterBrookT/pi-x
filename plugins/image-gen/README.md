# image-gen

generate_image through the Codex CLI.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `generate.ts`, `index.ts`.

## Ownership

- **Writes:** ~/.pix/artifacts/images/ (PIX_IMAGE_DIR overrides).
- **Check:** `node --test tests/image-gen/generate.test.mjs`.
