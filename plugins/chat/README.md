# chat

Pi sessions on this Mac message each other; waits and notices per session.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `chat.ts`, `index.ts`, `waiting.ts`.

## Ownership

- **Writes:** ~/.pi/agent/chat/<me>/{me.json,waiting.json,inbox/}, chat log.md.
- **Check:** `node scripts/test-run.mjs --area chat`.
