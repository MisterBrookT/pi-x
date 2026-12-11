# subagents

The `subagent` tool (pi-subagents behind a small start/status/steer/stop contract), worker/scout roles, helper lines, LSP.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `active-tool.ts`, `index.ts`, `open-runs.ts`, `simple-subagent.ts`, `subagent-policy.ts`, `subagent-widget.ts`.

## Ownership

- **Writes:** nothing of its own (pi-subagents writes its run dirs; Phi's config.json settings belong to background/subagent-settings.ts).
- **Check:** `npm run doctor` (session tools, subagent config, pi-subagents patch lines); `node scripts/smoke-session.mjs` (starts two real helpers); `node scripts/test-run.mjs --area background/subagents`.
