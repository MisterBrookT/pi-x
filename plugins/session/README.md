# session

The `session` tool: tracked work on long-lived Pi sessions.

- `start`: name, cwd, role plain | meta | desk, brief. A new session in tmux.
- `assign`: name, task. Hand a task to a session already on the board; the task goes as a chat message (chat's own send). A session not on the board is an error: use `chat send` with `wake:true`, or `start` it.
- `restart`: exact board name. Resumes saved history, role and todos in the same pane, or launches a stopped session. Waits up to 30 seconds for hub and chat confirmation. Never targets itself. `force:true` overrides busy, job and worker checks. Jobs and in-process workers stop; detached workers may continue. The worker list and check timer reset; tracked sessions re-arm checks.
- `list`: what this session tracks.
- `drop`: name. Stop tracking without a done.
- `end`: name. Close a live session; it can be resumed later. Refused when it is busy, has running jobs or workers, or has a question waiting, and for the session itself.

Delegate tracked work here; use `chat` for replies, fyi and coordination. Chat itself tracks nothing: a reply is just a message, and nothing waits on it.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`). Start runs `pi --name <name> '<brief>'` through `shared/launch.ts` in a tmux session on Phi's own tmux server, which the hub owns (`PHI_TMUX` = `phi-hub`; view it with `tmux -L phi-hub attach -t =<name>`), with `PHI_AGENT=<role>` (none for plain) and `PI_SESSION_ID` = its parent: the starter, none for a desk, the desk for a meta.

Started and assigned work is one record (`kind`: started | assigned). Each is open on the check clock (`shared/check-clock.ts`, at +30 and +60 min, then the lead decides; `check minutes=N` sets the next) until that session sends this one a chat message starting with `done:`, or leaves the board (an assigned one at once, a started one after it joined or 3 min). Records are session entries, so they survive /reload.

While any is open, the status `phi-sessions` says `Waiting on tools` / `Waiting on tools and research` / `Waiting on tools + 2` (no commas: `shared/strip-line.ts` splits on them), and the clock paints `check HH:MM` (`phi-check-time`, written only by the clock). `footer/status-text.ts` puts both on the row, so the Mac and phone strip show them with no job or subagent running.

## Ownership

- **Writes:** session entries `phi-session-started` (started and assigned), `phi-session-done` (done, or `dropped: true`); status `phi-sessions`.
- **Folder rule:** a started session's cwd must sit inside its lead's folder (the starter's; a meta's lead is the desk). Exceptions come from config `knobs.session.folderExceptions` (`[{ cwd, lead }]`, default none).
- **Check:** `node --test tests/session/*.test.mjs`.
