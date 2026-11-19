# health
Evening hours: a display-only wrap-up warning, once per clock hour on brook's first message; 'work late' silences it for 1 h. Nothing is blocked.
Writes: ~/.pix/health-override.json, ~/.pix/health-override-day.json (once-a-day work late), ~/.pix/health-override-warned.json (last warned hour), ~/.pix/health-log.jsonl.
Check: `npm run doctor` (health override line); `node scripts/test-run.mjs --area health`.
