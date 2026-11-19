# account
Accounts (Claude/Codex logins as data), usage readings, per-turn token usage, and Auto's routing (route-decide.ts) plus the context cap.
Writes: ~/.pix/accounts.json, claude-route, codex-route, accounts-usage.json, accounts-health.json, session-accounts.json (accounts.ts); ~/.pix/usage-turns.jsonl (usage.ts); ~/.pix/route-events.jsonl and route.json (route-log.ts).
Check: `node scripts/test-run.mjs --area models`; CLIs `node plugins/account/accounts-cli.ts list`, `node plugins/account/usage-cli.ts`.
