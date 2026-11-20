# foryou (4u)
Watches mail/chats (daemon dev.brook.pix-proactive), finds what needs brook, the 4u list, memory (`remember` asks Save / Don't save; no guard on direct edits).
Writes: ~/.pix/proactive/foryou.db (items, messages, rounds, sources, meta; db.ts only). Hand-edited: config.json (settings + chat rules) and prompt.md (the round prompt, seeded if missing). daemon.log is a log, memory/ is the 4u memory.
Replay a past round through the current prompt (dry): `node scripts/foryou-replay.mjs <round id>`.
Check: `npm run doctor` (4u daemon, data files); ~/.pix/proactive/daemon.log; `node scripts/test-run.mjs --area 4u`.
