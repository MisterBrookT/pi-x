# computer

Operate Mac apps and browser pages (pi-computer-use).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `chrome-wrapper.ts`, `computer-permissions.ts`, `computer-render.ts`, `computer-runner.ts`, `computer-screen.ts`, `computer-script.ts`, `index.ts`, `native/`, `wechat.ts`.

## Ownership

- **Writes:** the Chrome wrapper script; screenshots to temp.
- **Check:** `node --test tests/computer-*.test.mjs`.
