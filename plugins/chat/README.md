# chat

Pi sessions on this Mac message each other: send and receive only (brook 12-17). A reply is just a message; nothing waits on it. A lead checks a session by looking (board, hub tail).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `chat.ts`, `index.ts`, `alert.ts`.

## Rules

- Board name = the Pi session name (`/name`, `chat board name=`); 4u and learn are fixed. Tests: `tests/chat/flow-names-send.test.mjs`.
- `send` to an unknown name or a finished worker is an error listing similar live names; an asleep session queues, and the reply says so.
- A message is never lost with a turn that is cut (an update's reload, Esc): it is kept in phi.db until the session has it, then delivered once, in order (`plugins/shared/kept.ts`; job and subagent results too). Test: `tests/chat/flow-kept-across-reload.test.mjs`.

## Ownership

- **Writes:** ~/.pi/agent/chat/<me>/{me.json,inbox/}, chat log.md.
- **Check:** `node scripts/test.mjs tests/chat/*.test.mjs`.
