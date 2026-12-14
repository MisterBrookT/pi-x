# sidebar

brook's sidebar on both phi pages (docs/agents.md "Two tiers, the board, the sidebar"): group -> sessions -> running
subagents, the run state and the todo on the row (`phi  build: review 2/3  todo 3/9`), a group header's count of what needs
brook. Finished subagents leave the sidebar. Registered with the base's `sideConfigAdd` (base `docs/page-plugins.md`), marked
default; the new page's group menu (Sidebar) switches back to phi's own list.

- Data: the hub's board (base `plugins/remote/hub/groups.ts`, `GET /api/groups`, event `groups`): groups, roles, runs from
  `~/.phi/runs/<id>.jsonl`, todos, needs-you.
- Drag a session row onto a group header: its parent becomes that group's meta session (`POST /api/groups/parent`, kept in
  phi.db across restarts).

## Ownership

- **Writes:** nothing (the hub keeps the parent).
- **Check:** `node --test tests/sidebar/flow-sidebar.test.mjs` (with `PHI_PACKAGES=$PWD`).
