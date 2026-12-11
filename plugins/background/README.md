# background

Background commands, and Phi's settings in pi-subagents' config.json (quiet notices, toolActivation eager).

## How it is built

`index.ts` is the Pi extension (listed in package.json `pi.extensions`); the other files are its logic.
Files: `adopt-running.ts`, `index.ts`, `subagent-settings.ts`, `subagent-snapshot.ts`.

## Ownership

- **Writes:** ~/.pi/agent/extensions/subagent/config.json.
- **Check:** `npm run doctor` (subagent config line); `node scripts/test-run.mjs --area background/subagents`.
