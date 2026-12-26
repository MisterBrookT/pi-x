# session

The `session` tool starts long-lived Pi sessions, gives them work and tracks it. The tool's own description lists its actions.

- **session or chat:** give tracked work with `session`. It stays open, with checks, until that session sends a chat message starting with `done:` or leaves the board. `chat` is for replies, news and coordination: a reply is just a message, and nothing waits on it.
- **restart with `force:true`** interrupts a turn. Jobs and workers inside that Pi stop; detached workers may go on. History, role and todos come back; the worker list and the check timer start again.
- **end** closes a session that can be resumed later. It refuses while the session is busy, has jobs or workers running, or has a question waiting.
- **Folder rule:** a started session works inside its lead's folder. Exceptions: `knobs.session.folderExceptions` in `~/.phi/config.json`.
- See a started session: `tmux -L phi-hub attach -t =<name>`.

Check: `node --test tests/session/*.test.mjs`.
