# sidebar

brook's sidebar on both phi pages (docs/agents.md "Two tiers, the board, the sidebar"): group -> sessions -> running
subagents. A meta session's own row is its group's header, drawn once (brook 12-14), its sessions indented under it;
sessions in no group come after every group. The run state on the row (`phi  build: review 2/3`), "needs you" on a row
that asks; no todo on rows (brook 12-14). Finished subagents leave the sidebar. Registered with the base's `sideConfigAdd` (base `docs/page-plugins.md`), marked
default; the new page's group menu (Sidebar) switches back to phi's own list.

- Data: the hub's board (base `plugins/remote/hub/groups.ts`, `GET /api/groups`, event `groups`): groups, roles, runs from
  `~/.phi/runs/<id>.jsonl`, needs-you. A session back under a new id keeps its links (base `relinkParents`).
- Drag a session row onto a meta session's row: its parent becomes that meta session (`POST /api/groups/parent`, kept in
  phi.db across restarts).

## Ownership

- **Writes:** nothing (the hub keeps the parent).
- **Check:** `node --test tests/sidebar/flow-sidebar.test.mjs` (with `PHI_PACKAGES=$PWD`).
