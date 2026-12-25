# update

What a session does for pi-x's own versions (`scripts/update.mjs`): it records which version it runs from, and a free terminal
session moves to the new one by itself.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`).

- It only takes part when pi-x runs from `~/.pix/releases/<version>`.
- It moves 2 minutes after `~/.pix/live` changed, and only when nothing would be lost: no turn, question, draft, job or helper.
- phi and pi-x never both restart a session: the first one leaves the note `Symbol.for("pi.reload-asked")`, valid for 2 minutes.

## Ownership

- **Writes:** `~/.pix/run/<pid>.json`, removed on a real quit.
- **Check:** `node --test tests/update/update.test.mjs`.
