# session

The `session` tool: start a long-lived Pi session (`start`: name, cwd, role plain | meta | desk, brief) or list the ones this session started (`list`).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`). Start runs `pi --name <name> '<brief>'` through `core/launch.ts` in a tmux session on Phi's own tmux server, which the hub owns (`PHI_TMUX` = `phi-hub`; view it with `tmux -L phi-hub attach -t =<name>`), with `PHI_AGENT=<role>` (none for plain) and `PI_SESSION_ID` = its parent: the starter, none for a desk, the desk for a meta.
Each started session is open on the check clock (`shared/check-clock.ts`) until it sends the starter a chat message starting with `done:` or leaves the board. Started sessions are session entries, so they survive /reload.

## Ownership

- **Writes:** session entries `phi-session-started`, `phi-session-done`.
- **Folder rule:** a started session's cwd must sit inside its lead's folder (the starter's; a meta's lead is the desk). Exceptions live in `FOLDER_EXCEPTIONS`: hub under tools, kestrel under ml.
- **Check:** `node --test tests/session/index.test.mjs`.
