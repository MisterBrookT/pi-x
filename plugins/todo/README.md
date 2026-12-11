# todo

Task plans (update_plan) and their widget.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `index.ts`, `state-reminder.ts`, `todo-list.ts`.

## Ownership

- **Writes:** plan state in the session.
- **Check:** `node --test tests/todo-*.test.mjs`.
