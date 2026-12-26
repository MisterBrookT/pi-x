# subagents

The `subagent` tool: the npm package pi-subagents behind a smaller start, status, steer, stop and close. The package is never patched; every change is made in this folder.

**Stay on 0.90.0 until this plugin is adapted.** In 0.91.0 `subagent` only starts children: status, steer, resume and stop are separate tools, calls in the old shape are refused, and the `SubagentParams` export is gone. Here that breaks steering a finished or stopped run and the schema check. To see it, install 0.91.0 and run `tests/subagents/flow-steer-resume-integration.test.mjs` and `tests/subagents/simple-subagent.test.mjs`.

Check: `node scripts/test.mjs tests/subagents/*.test.mjs`. With real helpers: `node ~/.phi/live/scripts/smoke-session.mjs`.
