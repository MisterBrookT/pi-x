# subagents

The `subagent` tool (pi-subagents behind a small start/status/steer/stop/close contract), worker/scout roles, helper lines, LSP.

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
pi-subagents is the npm package, pinned exactly in package.json (MIT, license in `node_modules/pi-subagents/LICENSE`), never patched; every Phi change is made here: `fleet-line.ts` (← alone opens the subagent line, no summary line under the input) and `child.ts` (inside a child: Pi's `tool_search`, the brief's `name:` line as the session name).
**Stay on 0.90.0 until this plugin is adapted.** In 0.91.0 `subagent` only starts children: status, steer, resume and stop are separate tools, calls in the old shape are refused, and the `SubagentParams` export is gone. Here that breaks steering a finished or stopped run and the schema check. To see it, install 0.91.0 and run `tests/subagents/flow-steer-resume-integration.test.mjs` and `tests/subagents/simple-subagent.test.mjs`.
Files: `active-tool.ts`, `child.ts`, `fleet-line.ts`, `index.ts`, `open-runs.ts`, `simple-subagent.ts`, `subagent-policy.ts`, `subagent-settings.ts`, `subagent-widget.ts`.

## Ownership

- **Writes:** ~/.pi/agent/extensions/subagent/config.json (Phi's settings for pi-subagents: quiet notices, toolActivation eager; `subagent-settings.ts`). pi-subagents writes its run dirs.
- **Check:** `npm --prefix ~/.phi/live run doctor` (session tools, subagent config); `node ~/.phi/live/scripts/smoke-session.mjs` (starts two real helpers); `node scripts/test.mjs tests/subagents/*.test.mjs`.
