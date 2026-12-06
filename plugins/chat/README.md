# chat

Pi sessions on this Mac message each other; waits and notices per session.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `chat.ts`, `index.ts`, `waiting.ts`.

## Rules

- Board name = the Pi session name (`/name`, `chat board name=`); 4u and learn are fixed. Tests: `tests/chat/flow-names-send.test.mjs`.
- `send` to an unknown name or a finished worker is an error listing similar live names; an asleep session queues, and the reply says so.

## Ownership

- **Writes:** ~/.pi/agent/chat/<me>/{me.json,waiting.json,inbox/}, chat log.md.
- **Check:** `node scripts/test-run.mjs --area chat`.
