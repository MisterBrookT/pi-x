# health
Rest hours and 'work late' overrides that lock/unlock sessions.
Writes: ~/.pix/health-override.json, ~/.pix/health-override-day.json (once-a-day work late), ~/.pix/health-log.jsonl.
Check: `npm run doctor` (health override line); `node scripts/test-run.mjs --area health`.
